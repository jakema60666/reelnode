/**
 * ReelNode - src/core/imagePromptLock.js
 * Zero-dependency pure ESM core module for deterministic image_prompt locking (#3).
 *
 * Ensures every generated/assembled static first-frame image_prompt strictly carries
 * and locks:
 *  - Character locks ([[CHAR_LOCK: ...]]): name, age, appearance/immutable traits
 *    (from Q4 characterWardrobe locked traits + character_card), and outfit/styling
 *    (from Q4 bound/active outfit or character_card).
 *  - Scene lock ([[SCENE_LOCK: ...]]): location/name, timeOfDay, and key anchors.
 *
 * Design rules:
 *  - NEVER fabricate demo defaults (missing fields stay `待填` and emit explicit warnings).
 *  - Idempotent: repeated composition replaces existing [[CHAR_LOCK: ...]] / [[SCENE_LOCK: ...]]
 *    without stacking duplicates or touching Q3 [[LIGHTING: ...]], Q4 [[IDENTITY_LOCK: ...]] /
 *    [[OUTFIT: ...]], Q5 [[STYLE_PACK: ...]], or dynamic video_prompt timelines.
 *  - Cross-shot deterministic: identical character/scene inputs yield byte-identical
 *    lock blocks and 8-char FNV-1a fingerprints (`lockHash`) across shots.
 */

export const CHAR_LOCK_BLOCK_REGEX = /\[\[CHAR_LOCK:[\s\S]*?\]\]/gi;
export const SCENE_LOCK_BLOCK_REGEX = /\[\[SCENE_LOCK:[\s\S]*?\]\]/gi;
// PROP_LOCK regex exported below with resolvePropLock

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function stripAt(v) {
  return cleanStr(v).replace(/^@+/, '').trim();
}

function normalizeKey(v) {
  return stripAt(v).toLowerCase().replace(/\s+/g, '');
}

function uniqueStrings(arr) {
  const seen = new Set();
  const out = [];
  for (const item of arr || []) {
    const s = cleanStr(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function formatAnchors(raw) {
  if (Array.isArray(raw)) {
    return uniqueStrings(raw).join('、');
  }
  return cleanStr(raw);
}

/**
 * Deterministic 32-bit FNV-1a hex fingerprint (8 lowercase hex chars).
 * Zero external dependencies, identical in Node ESM and browser runtimes.
 */
export function computeLockHash(input = '') {
  const str = cleanStr(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Strips ONLY [[CHAR_LOCK: ...]] and [[SCENE_LOCK: ...]] blocks while preserving
 * Q3 [[LIGHTING: ...]], Q4 [[IDENTITY_LOCK: ...]] / [[OUTFIT: ...]],
 * Q5 [[STYLE_PACK: ...]], and all user prompt text verbatim.
 */
export function stripImagePromptLocks(prompt = '') {
  return String(prompt ?? '')
    .replace(/^[ \t]*\[\[(?:CHAR_LOCK|SCENE_LOCK|PROP_LOCK):[\s\S]*?\]\][ \t]*\r?\n?/gim, '')
    .replace(CHAR_LOCK_BLOCK_REGEX, '')
    .replace(SCENE_LOCK_BLOCK_REGEX, '')
    .replace(/\[\[PROP_LOCK:[\s\S]*?\]\]/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildOutfitSummaryFromWardrobe(outfit, version = null) {
  if (!outfit || typeof outfit !== 'object') return '';
  let fields = outfit.fields || outfit;
  let verNum = outfit.currentVersion || null;
  if (Array.isArray(outfit.history) && outfit.history.length > 0) {
    const targetVer = version != null ? Number(version) : Number(outfit.currentVersion || 0);
    const snap = outfit.history.find((s) => Number(s.version) === targetVer)
      || outfit.history[outfit.history.length - 1];
    if (snap) {
      fields = snap.fields || fields;
      verNum = snap.version || verNum;
    }
  }
  const parts = [];
  if (outfit.name) {
    parts.push(verNum ? `${outfit.name} v${verNum}` : cleanStr(outfit.name));
  }
  if (cleanStr(fields.clothing)) parts.push(`服装:${cleanStr(fields.clothing)}`);
  if (cleanStr(fields.hair)) parts.push(`发型:${cleanStr(fields.hair)}`);
  if (cleanStr(fields.accessories)) parts.push(`配饰:${cleanStr(fields.accessories)}`);
  if (cleanStr(fields.makeup)) parts.push(`妆容:${cleanStr(fields.makeup)}`);
  if (cleanStr(fields.shoes)) parts.push(`鞋履:${cleanStr(fields.shoes)}`);
  if (Array.isArray(fields.palette) && fields.palette.length > 0) {
    parts.push(`色调:${uniqueStrings(fields.palette).join('/')}`);
  }
  if (!parts.length && cleanStr(fields.extraPrompt)) {
    parts.push(cleanStr(fields.extraPrompt));
  }
  return parts.join('，');
}

function findCharacterRecord(ref, context = {}) {
  if (ref && typeof ref === 'object') return ref;
  const key = normalizeKey(ref);
  if (!key) return null;

  const lists = [];
  if (Array.isArray(context.characterCards)) lists.push(...context.characterCards);
  if (Array.isArray(context.characters)) lists.push(...context.characters);
  if (Array.isArray(context.nodes)) {
    lists.push(...context.nodes.filter((n) => n && n.type === 'character_card'));
  }

  for (const item of lists) {
    if (!item || typeof item !== 'object') continue;
    const candidates = [
      item.name,
      item.characterId,
      item.id,
      item.slotTag,
      item.data?.slotTag,
      item.data?.name,
      item.title ? cleanStr(item.title).replace(/\s*[·\-]\s*角色卡.*$/, '') : '',
      ...(Array.isArray(item.aliases) ? item.aliases : []),
      ...(Array.isArray(item.data?.aliases) ? item.data.aliases : []),
    ].map(normalizeKey).filter(Boolean);
    if (candidates.includes(key)) return item;
  }

  if (context.wardrobeState && context.wardrobeState.characters) {
    for (const entry of Object.values(context.wardrobeState.characters)) {
      if (!entry) continue;
      if (normalizeKey(entry.name) === key || normalizeKey(entry.characterId) === key) {
        return entry;
      }
    }
  }
  return null;
}

function findWardrobeCharacter(ref, keyName, context = {}) {
  const ws = context.wardrobeState;
  if (!ws || !ws.characters || typeof ws.characters !== 'object') return null;
  const targetKeys = uniqueStrings([normalizeKey(ref), normalizeKey(keyName)].filter(Boolean));
  for (const entry of Object.values(ws.characters)) {
    if (!entry) continue;
    const ek = [normalizeKey(entry.characterId), normalizeKey(entry.name)].filter(Boolean);
    if (ek.some((k) => targetKeys.includes(k))) return entry;
  }
  return null;
}

function findSceneRecord(ref, context = {}) {
  if (ref && typeof ref === 'object') return ref;
  const key = normalizeKey(ref);
  if (!key) return null;

  const lists = [];
  if (context.scene && typeof context.scene === 'object') lists.push(context.scene);
  if (context.sceneBible && typeof context.sceneBible === 'object') {
    if (Array.isArray(context.sceneBible)) lists.push(...context.sceneBible);
    else lists.push(context.sceneBible);
  }
  if (context.sceneInfo && typeof context.sceneInfo === 'object') lists.push(context.sceneInfo);
  if (Array.isArray(context.sceneCards)) lists.push(...context.sceneCards);
  if (Array.isArray(context.scenes)) lists.push(...context.scenes);
  if (Array.isArray(context.nodes)) {
    lists.push(...context.nodes.filter((n) => n && n.type === 'scene_card'));
  }

  for (const item of lists) {
    if (!item || typeof item !== 'object') continue;
    const candidates = [
      item.name,
      item.location,
      item.sceneId,
      item.id,
      item.slotTag,
      item.data?.slotTag,
      item.data?.location,
      item.data?.name,
      item.title ? cleanStr(item.title).replace(/\s*[·\-]\s*场景卡.*$/, '') : '',
    ].map(normalizeKey).filter(Boolean);
    if (candidates.includes(key)) return item;
  }
  return null;
}

/**
 * Resolves a single character lock record from character_card, plain character object,
 * and/or Q4 characterWardrobe state. Never fabricates missing values.
 */
export function resolveCharacterLock(refOrObj, context = {}) {
  const card = findCharacterRecord(refOrObj, context);
  const rawName = typeof refOrObj === 'string'
    ? stripAt(refOrObj)
    : stripAt(
      refOrObj?.name
        || refOrObj?.data?.slotTag
        || refOrObj?.slotTag
        || (refOrObj?.title ? cleanStr(refOrObj.title).replace(/\s*[·\-]\s*角色卡.*$/, '') : '')
        || refOrObj?.characterId
        || refOrObj?.id
        || ''
    );
  const name = stripAt(
    card?.name
      || card?.data?.slotTag
      || card?.slotTag
      || (card?.title ? cleanStr(card.title).replace(/\s*[·\-]\s*角色卡.*$/, '') : '')
      || rawName
  );
  const wardrobeChar = findWardrobeCharacter(card?.characterId || card?.id || rawName, name, context);

  // Age: strict lookup, never fabricate
  const age = cleanStr(
    card?.age
      ?? card?.data?.age
      ?? card?.lockChecklist?.age
      ?? card?.data?.lockChecklist?.age
      ?? wardrobeChar?.age
      ?? ''
  );

  // Appearance / immutable signature traits (merge Q4 locked traits + card appearance)
  const lockedTraitsSource = Array.isArray(wardrobeChar?.traits)
    ? wardrobeChar.traits
    : Array.isArray(card?.traits)
      ? card.traits
      : [];
  const lockedTraitTags = lockedTraitsSource
    .filter((t) => t && t.locked !== false && (t.promptTag || t.label))
    .map((t) => cleanStr(t.promptTag || t.label))
    .filter(Boolean);

  const rawAppearance = cleanStr(
    card?.appearance
      ?? card?.data?.appearance
      ?? card?.lockChecklist?.appearance
      ?? card?.data?.lockChecklist?.appearance
      ?? card?.description
      ?? card?.data?.description
      ?? ''
  );
  const appearanceParts = uniqueStrings([
    ...(rawAppearance ? [rawAppearance] : []),
    ...lockedTraitTags.filter((tag) => !rawAppearance.includes(tag)),
  ]);
  const appearance = appearanceParts.join('，');

  // Outfit: Q4 shot binding -> Q4 active outfit -> card outfit -> shot styling
  let outfit = '';
  const shotId = cleanStr(context.shotId || '');
  const shotBinding = shotId && context.wardrobeState?.shotBindings?.[shotId];
  if (
    wardrobeChar
    && shotBinding
    && (
      normalizeKey(shotBinding.characterId) === normalizeKey(wardrobeChar.characterId)
      || normalizeKey(shotBinding.characterName) === normalizeKey(wardrobeChar.name)
    )
    && Array.isArray(wardrobeChar.outfits)
  ) {
    const bound = wardrobeChar.outfits.find((o) => o.outfitId === shotBinding.outfitId);
    if (bound) {
      outfit = buildOutfitSummaryFromWardrobe(bound, shotBinding.version);
    }
  }
  if (!outfit && wardrobeChar && Array.isArray(wardrobeChar.outfits) && wardrobeChar.outfits.length > 0) {
    const active = wardrobeChar.activeOutfitId
      ? wardrobeChar.outfits.find((o) => o.outfitId === wardrobeChar.activeOutfitId)
      : wardrobeChar.outfits[0];
    if (active) {
      outfit = buildOutfitSummaryFromWardrobe(active, wardrobeChar.activeVersion);
    }
  }
  if (!outfit) {
    outfit = cleanStr(
      card?.outfit
        ?? card?.costume
        ?? card?.data?.outfit
        ?? card?.lockChecklist?.outfit
        ?? card?.data?.lockChecklist?.outfit
        ?? context.shotStyling
        ?? ''
    );
  }

  const missingFields = [];
  if (!age) {
    missingFields.push({
      code: 'missing_character_age',
      field: 'age',
      entity: name || '未命名角色',
      message: `角色「${name || '未命名角色'}」缺少年龄锁定值（保持待填，未编造默认值）`,
    });
  }
  if (!appearance) {
    missingFields.push({
      code: 'missing_character_appearance',
      field: 'appearance',
      entity: name || '未命名角色',
      message: `角色「${name || '未命名角色'}」缺少外观/不可变特征锁定值（保持待填，未编造默认值）`,
    });
  }
  if (!outfit) {
    missingFields.push({
      code: 'missing_character_outfit',
      field: 'outfit',
      entity: name || '未命名角色',
      message: `角色「${name || '未命名角色'}」缺少服装/造型锁定值（保持待填，未编造默认值）`,
    });
  }

  const canonical = `CHAR|${name}|age=${age}|appearance=${appearance}|outfit=${outfit}`;
  const lockHash = computeLockHash(canonical);
  const block = name
    ? `[[CHAR_LOCK: ${name} | 年龄:${age || '待填'} | 外观:${appearance || '待填'} | 服装:${outfit || '待填'} | fp=${lockHash}]]`
    : '';

  return {
    entityType: 'character',
    name,
    age,
    appearance,
    lockedTraits: lockedTraitTags,
    outfit,
    missingFields,
    complete: missingFields.length === 0,
    lockHash,
    block,
  };
}

/**
 * Resolves a scene lock record from scene_card / sceneBible / plain scene object.
 * Never fabricates demo defaults (empty fields stay `待填` and emit explicit warnings).
 */
export function resolveSceneLock(refOrObj, context = {}) {
  const card = findSceneRecord(refOrObj, context);
  const rawName = typeof refOrObj === 'string'
    ? stripAt(refOrObj)
    : stripAt(
      refOrObj?.name
        || refOrObj?.location
        || refOrObj?.data?.slotTag
        || refOrObj?.slotTag
        || (refOrObj?.title ? cleanStr(refOrObj.title).replace(/\s*[·\-]\s*场景卡.*$/, '') : '')
        || ''
    );
  const name = stripAt(
    card?.name
      || card?.data?.name
      || card?.data?.slotTag
      || card?.slotTag
      || (card?.title ? cleanStr(card.title).replace(/\s*[·\-]\s*场景卡.*$/, '') : '')
      || rawName
  );
  const location = cleanStr(
    card?.location
      ?? card?.data?.location
      ?? card?.data?.lockChecklist?.layout
      ?? card?.lockChecklist?.layout
      ?? card?.data?.slotTag
      ?? card?.slotTag
      ?? rawName
      ?? name
      ?? ''
  );
  const timeOfDay = cleanStr(
    card?.timeOfDay
      ?? card?.time
      ?? card?.data?.timeOfDay
      ?? card?.data?.time
      ?? card?.data?.lockChecklist?.timeOfDay
      ?? card?.lockChecklist?.timeOfDay
      ?? context.sceneTimeOfDay
      ?? ''
  );
  const anchors = formatAnchors(
    card?.anchors
      ?? card?.data?.anchors
      ?? card?.data?.lockChecklist?.anchors
      ?? card?.lockChecklist?.anchors
      ?? context.sceneAnchor
      ?? ''
  );

  const missingFields = [];
  if (!location) {
    missingFields.push({
      code: 'missing_scene_location',
      field: 'location',
      entity: name || '未命名场景',
      message: `场景「${name || '未命名场景'}」缺少地点锁定值（保持待填，未编造默认值）`,
    });
  }
  if (!timeOfDay) {
    missingFields.push({
      code: 'missing_scene_time',
      field: 'timeOfDay',
      entity: name || '未命名场景',
      message: `场景「${name || '未命名场景'}」缺少时间锁定值（保持待填，未编造默认值）`,
    });
  }
  if (!anchors) {
    missingFields.push({
      code: 'missing_scene_anchors',
      field: 'anchors',
      entity: name || '未命名场景',
      message: `场景「${name || '未命名场景'}」缺少关键锚点锁定值（保持待填，未编造默认值）`,
    });
  }

  const label = name || location;
  const canonical = `SCENE|${label}|location=${location}|time=${timeOfDay}|anchors=${anchors}`;
  const lockHash = computeLockHash(canonical);
  const block = label || location || timeOfDay || anchors
    ? `[[SCENE_LOCK: ${label || '未填场景'} | 地点:${location || '待填'} | 时间:${timeOfDay || '待填'} | 锚点:${anchors || '待填'} | fp=${lockHash}]]`
    : '';

  return {
    entityType: 'scene',
    name: label,
    location,
    timeOfDay,
    anchors,
    missingFields,
    complete: missingFields.length === 0,
    lockHash,
    block,
  };
}

/**
 * Idempotently injects [[SCENE_LOCK: ...]] and [[CHAR_LOCK: ...]] blocks into
 * a static image_prompt without duplicating blocks or touching Q3/Q4/Q5 markers.
 */
export function composeLockedImagePrompt(basePrompt = '', opts = {}) {
  const rawBase = stripImagePromptLocks(basePrompt);
  const charInputs = Array.isArray(opts.characters) ? opts.characters : [];
  const seenCharKeys = new Set();
  const characterLocks = [];

  for (const ch of charInputs) {
    const lock = resolveCharacterLock(ch, opts);
    const key = normalizeKey(lock.name);
    if (!key || seenCharKeys.has(key)) continue;
    seenCharKeys.add(key);
    characterLocks.push(lock);
  }

  const sceneLock = opts.scene ? resolveSceneLock(opts.scene, opts) : null;
  const propLocks = (Array.isArray(opts.props)?opts.props:[]).map((pr)=>resolvePropLock(pr,opts)).filter((pr)=>pr.name);
  const lockBlocks = [
    ...(sceneLock && sceneLock.block ? [sceneLock.block] : []),
    ...characterLocks.map((c) => c.block).filter(Boolean),
    ...propLocks.map((pr) => pr.block).filter(Boolean),
  ];

  // Insert lock blocks right after [首帧静态画面 / image_prompt] header if present;
  // otherwise prepend cleanly so existing Q3/Q4/Q5 markers remain untouched at tail.
  let image_prompt = rawBase;
  if (lockBlocks.length > 0) {
    const headerRegex = /^(\[首帧静态画面\s*\/\s*image_prompt\][^\n]*)/;
    if (headerRegex.test(rawBase)) {
      image_prompt = rawBase.replace(headerRegex, `$1\n${lockBlocks.join('\n')}`);
    } else if (rawBase) {
      image_prompt = `${lockBlocks.join('\n')}\n${rawBase}`;
    } else {
      image_prompt = lockBlocks.join('\n');
    }
  }

  const sortedCharHashes = [...characterLocks]
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    .map((c) => `${c.name}:${c.lockHash}`);
  const combinedCanonical = [
    sceneLock ? `S:${sceneLock.name}:${sceneLock.lockHash}` : 'S:',
    ...sortedCharHashes.map((h) => `C:${h}`),
  ].join('|');
  const lockHash = computeLockHash(combinedCanonical);

  const warnings = [
    ...(sceneLock ? sceneLock.missingFields : []),
    ...characterLocks.flatMap((c) => c.missingFields),
  ];

  const validation = validateImagePromptLocks(image_prompt, {
    ...opts,
    characters: charInputs,
    scene: opts.scene || null,
  });

  return {
    image_prompt,
    characterLocks,
    sceneLock,
    propLocks,
    lockHash,
    warnings,
    validation,
  };
}

/**
 * Validates whether an image_prompt strictly carries and locks character age,
 * appearance/traits, outfit, and scene location, timeOfDay, and key anchors.
 */
export function validateImagePromptLocks(imagePrompt = '', opts = {}) {
  const prompt = cleanStr(imagePrompt);
  const charInputs = Array.isArray(opts.characters) ? opts.characters : [];
  const seen = new Set();
  const resolvedChars = [];
  for (const ch of charInputs) {
    const lock = resolveCharacterLock(ch, opts);
    const key = normalizeKey(lock.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    resolvedChars.push(lock);
  }
  const resolvedScene = opts.scene ? resolveSceneLock(opts.scene, opts) : null;

  const missing = [];
  const checkedItems = [];

  for (const ch of resolvedChars) {
    const hasBlock = Boolean(ch.block && prompt.includes(ch.block));
    if (!hasBlock) {
      missing.push({
        code: 'unapplied_character_lock',
        field: 'char_lock',
        entity: ch.name,
        message: `image_prompt 缺少角色「${ch.name}」的 [[CHAR_LOCK]] 锁定块或指纹不一致`,
      });
    }

    if (!ch.age) {
      missing.push(...ch.missingFields.filter((m) => m.field === 'age'));
    } else if (!prompt.includes(ch.age)) {
      missing.push({
        code: 'missing_character_age_in_prompt',
        field: 'age',
        entity: ch.name,
        message: `image_prompt 未带入角色「${ch.name}」年龄：${ch.age}`,
      });
    } else {
      checkedItems.push({ entity: ch.name, field: 'age', ok: true });
    }

    if (!ch.appearance) {
      missing.push(...ch.missingFields.filter((m) => m.field === 'appearance'));
    } else if (!prompt.includes(ch.appearance)) {
      missing.push({
        code: 'missing_character_appearance_in_prompt',
        field: 'appearance',
        entity: ch.name,
        message: `image_prompt 未带入角色「${ch.name}」外观/不可变特征：${ch.appearance}`,
      });
    } else {
      checkedItems.push({ entity: ch.name, field: 'appearance', ok: true });
    }

    if (!ch.outfit) {
      missing.push(...ch.missingFields.filter((m) => m.field === 'outfit'));
    } else if (!prompt.includes(ch.outfit)) {
      missing.push({
        code: 'missing_character_outfit_in_prompt',
        field: 'outfit',
        entity: ch.name,
        message: `image_prompt 未带入角色「${ch.name}」服装/造型：${ch.outfit}`,
      });
    } else {
      checkedItems.push({ entity: ch.name, field: 'outfit', ok: true });
    }
  }

  if (resolvedScene) {
    const hasSceneBlock = Boolean(resolvedScene.block && prompt.includes(resolvedScene.block));
    if (!hasSceneBlock) {
      missing.push({
        code: 'unapplied_scene_lock',
        field: 'scene_lock',
        entity: resolvedScene.name || '场景',
        message: `image_prompt 缺少场景「${resolvedScene.name || '场景'}」的 [[SCENE_LOCK]] 锁定块或指纹不一致`,
      });
    }

    if (!resolvedScene.location) {
      missing.push(...resolvedScene.missingFields.filter((m) => m.field === 'location'));
    } else if (!prompt.includes(resolvedScene.location)) {
      missing.push({
        code: 'missing_scene_location_in_prompt',
        field: 'location',
        entity: resolvedScene.name,
        message: `image_prompt 未带入场景地点：${resolvedScene.location}`,
      });
    } else {
      checkedItems.push({ entity: resolvedScene.name, field: 'location', ok: true });
    }

    if (!resolvedScene.timeOfDay) {
      missing.push(...resolvedScene.missingFields.filter((m) => m.field === 'timeOfDay'));
    } else if (!prompt.includes(resolvedScene.timeOfDay)) {
      missing.push({
        code: 'missing_scene_time_in_prompt',
        field: 'timeOfDay',
        entity: resolvedScene.name,
        message: `image_prompt 未带入场景时间：${resolvedScene.timeOfDay}`,
      });
    } else {
      checkedItems.push({ entity: resolvedScene.name, field: 'timeOfDay', ok: true });
    }

    if (!resolvedScene.anchors) {
      missing.push(...resolvedScene.missingFields.filter((m) => m.field === 'anchors'));
    } else if (!prompt.includes(resolvedScene.anchors)) {
      missing.push({
        code: 'missing_scene_anchors_in_prompt',
        field: 'anchors',
        entity: resolvedScene.name,
        message: `image_prompt 未带入场景关键锚点：${resolvedScene.anchors}`,
      });
    } else {
      checkedItems.push({ entity: resolvedScene.name, field: 'anchors', ok: true });
    }
  }

  const propInputs = Array.isArray(opts.props) ? opts.props : [];
  for (const pr of propInputs) {
    const lock = resolvePropLock(pr, opts);
    if (lock.name && !prompt.includes(lock.block)) missing.push({code:'unapplied_prop_lock',field:'prop_lock',entity:lock.name,
      message:`image_prompt 缺少道具「${lock.name}」的 [[PROP_LOCK]] 锁定块`});
    else if (lock.name) checkedItems.push({entity:lock.name,field:'prop_lock',ok:true});
  }
  if (opts.sceneSheet) {
    const sheet = validateSceneSheetPrompt(prompt);
    for (const i of sheet.issues) if (i.severity==='error') missing.push({code:i.code,field:'scene_sheet',entity:resolvedScene?.name||'场景',message:i.message});
  }
  const totalChecks = resolvedChars.length * 3 + (resolvedScene ? 3 : 0) + propInputs.length;
  const passedChecks = checkedItems.length;
  const consistencyScore = totalChecks > 0 ? Math.round((passedChecks / totalChecks) * 100) : 100;

  const hasCharLockTag = /\[\[CHAR_LOCK:[\s\S]*?\]\]/i.test(prompt);
  const hasSceneLockTag = /\[\[SCENE_LOCK:[\s\S]*?\]\]/i.test(prompt);
  const sortedCharHashes = [...resolvedChars]
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    .map((c) => `${c.name}:${c.lockHash}`);
  const lockHash = computeLockHash([
    resolvedScene ? `S:${resolvedScene.name}:${resolvedScene.lockHash}` : 'S:',
    ...sortedCharHashes.map((h) => `C:${h}`),
  ].join('|'));

  return {
    ok: missing.length === 0,
    consistencyScore,
    totalChecks,
    passedChecks,
    hasCharacterLock: hasCharLockTag,
    hasSceneLock: hasSceneLockTag,
    lockHash,
    missing,
    warnings: missing,
  };
}

/**
 * Verifies cross-shot lock consistency: the same character or scene appearing across
 * multiple shots must emit identical lockHash and block text with zero drift or omission.
 */
export function checkCrossShotLockConsistency(shotLockResults = []) {
  const byCharacter = {};
  const byScene = {};
  const drifts = [];

  shotLockResults.forEach((res, idx) => {
    const shotLabel = res.shotId || `shot_${idx + 1}`;
    for (const ch of (res.characterLocks || [])) {
      const key = normalizeKey(ch.name);
      if (!key) continue;
      if (!byCharacter[key]) {
        byCharacter[key] = { name: ch.name, lockHash: ch.lockHash, block: ch.block, shots: [shotLabel] };
      } else {
        byCharacter[key].shots.push(shotLabel);
        if (byCharacter[key].lockHash !== ch.lockHash || byCharacter[key].block !== ch.block) {
          drifts.push({
            entityType: 'character',
            name: ch.name,
            shot: shotLabel,
            expectedHash: byCharacter[key].lockHash,
            actualHash: ch.lockHash,
            message: `角色「${ch.name}」在 ${shotLabel} 中的锁定指纹发生漂移（${byCharacter[key].lockHash} -> ${ch.lockHash}）`,
          });
        }
      }
    }

    if (res.sceneLock && res.sceneLock.name) {
      const key = normalizeKey(res.sceneLock.name);
      if (!byScene[key]) {
        byScene[key] = { name: res.sceneLock.name, lockHash: res.sceneLock.lockHash, block: res.sceneLock.block, shots: [shotLabel] };
      } else {
        byScene[key].shots.push(shotLabel);
        if (byScene[key].lockHash !== res.sceneLock.lockHash || byScene[key].block !== res.sceneLock.block) {
          drifts.push({
            entityType: 'scene',
            name: res.sceneLock.name,
            shot: shotLabel,
            expectedHash: byScene[key].lockHash,
            actualHash: res.sceneLock.lockHash,
            message: `场景「${res.sceneLock.name}」在 ${shotLabel} 中的锁定指纹发生漂移（${byScene[key].lockHash} -> ${res.sceneLock.lockHash}）`,
          });
        }
      }
    }
  });

  return {
    consistent: drifts.length === 0,
    drifts,
    byCharacter,
    byScene,
  };
}

// ---- Deep-reference P0/P1: prop lock, scene empty-sheet, stale marking ----
export const PROP_LOCK_BLOCK_REGEX = /\[\[PROP_LOCK:[\s\S]*?\]\]/gi;
export function resolvePropLock(refOrObj, context = {}) {
  const obj = refOrObj && typeof refOrObj === 'object' ? refOrObj : { name: cleanStr(refOrObj) };
  const name = stripAt(obj.name || obj.propId || obj.id || '');
  const material = cleanStr(obj.material), color = cleanStr(obj.color),
    size = cleanStr(obj.size || obj.scale), wear = cleanStr(obj.wear || obj.condition);
  const missingFields = ['material','color','size'].filter((f)=>!cleanStr(obj[f]||(f==='size'?obj.scale:'')))
    .map((field)=>({code:'missing_prop_field',field,entity:name,message:`道具「${name}」缺少 ${field} 锁定字段`}));
  const canonical = [name,material,color,size,wear].join('|');
  const lockHash = computeLockHash(canonical);
  const block = name ? `[[PROP_LOCK: ${name} | 材质:${material||'待填'} | 颜色:${color||'待填'} | 尺寸:${size||'待填'}${wear?` | 磨损:${wear}`:''} | #${lockHash}]]` : '';
  return { name, material, color, size, wear, missingFields, complete: missingFields.length===0, lockHash, block };
}
export function buildPropSheetPrompt(prop = {}) {
  const lock = resolvePropLock(prop);
  return `${lock.block}\n纯白背景单品静物，标准产品摄影视角，边缘完整无裁切，比例准确，无手无人物，背景不承载叙事。道具：${lock.name}，材质${lock.material||'待填'}，颜色${lock.color||'待填'}，尺寸${lock.size||'待填'}。No text, no watermark.`;
}
export function validateSceneSheetPrompt(prompt = '') {
  const text = cleanStr(prompt); const issues = [];
  if (!/无人物|空场景|没有任何人物/.test(text)) issues.push({code:'scene_sheet_not_empty',severity:'error',message:'场景设定图缺少「无人物/空场景」声明'});
  const layers = ['前景','中景','后景','出入口'].filter((k)=>text.includes(k));
  if (layers.length < 3) issues.push({code:'scene_sheet_layers',severity:'warning',message:`场景设定图前/中/后景/出入口仅覆盖 ${layers.length}/4`});
  if (/(男子|女子|少年|少女|老人|路人)(站|走|坐|跑)/.test(text)) issues.push({code:'scene_sheet_person_action',severity:'warning',message:'场景设定图疑似混入人物动作'});
  return { ok: !issues.some((i)=>i.severity==='error'), layers, issues };
}
export function markShotStaleOnActionChange(prevShot = {}, nextShot = {}) {
  const changed = cleanStr(prevShot.action) !== cleanStr(nextShot.action)
    || cleanStr(prevShot.dialogue) !== cleanStr(nextShot.dialogue);
  if (!changed) return { ...nextShot, stale: Boolean(nextShot.stale), staleFields: nextShot.staleFields || [] };
  return { ...nextShot, stale: true,
    staleFields: ['image_prompt','video_prompt','sfx'],
    actionHash: computeLockHash(cleanStr(nextShot.action)+'|'+cleanStr(nextShot.dialogue)) };
}
