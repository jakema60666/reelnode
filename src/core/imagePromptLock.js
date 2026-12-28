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

import { ANTI_SPLIT_NEGATIVE_PROMPT } from './protocolPromptCompiler.js';
export { ANTI_SPLIT_NEGATIVE_PROMPT };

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

/** Time-of-day bucket shared by scene locks, lighting derivation and cross-shot checks. */
export function timeBucketOf(timeOfDay = '') {
  const s = cleanStr(timeOfDay);
  if (/(?:天黑后|入夜|夜晚|夜里|深夜|午夜|半夜|夜幕|凌晨|^夜$)/.test(s)) return 'NIGHT';
  if (/(?:傍晚|黄昏|日落|天黑前|暮色)/.test(s)) return 'DUSK';
  if (/(?:清晨|破晓|黎明|晨光|晓)/.test(s)) return 'DAWN';
  return 'DAY';
}

const WARDROBE_PHRASE_RE = /(?:短打|长衫|长袍|长褂|袍子|长裤|短裤|裤子|裙|衣衫|衣裳|上衣|外衣|衫|褂|甲胄|铠甲|披风|斗篷|大衣|风衣|外套|马甲|坎肩|背心|围裙|腰带|束带|僧衣|道袍|校服|制服|西装|衬衫|布鞋|草鞋|皮靴|靴子|鞋履|冠帽|帽子|头巾|手套|赤裸上半身|赤裸上身|赤膊|光着膀子|光膀子|坦胸)/;
/**
 * Derives wardrobe phrases from a free-text character lock (manifest `lock`)
 * by keeping only clauses that name clothing / bare-chest state. Never invents:
 * no clothing clause -> '' (caller keeps 待填 / explicit wardrobe wins).
 */
export function deriveWardrobeFromLock(lockText = '') {
  const clauses = cleanStr(lockText).split(/[，,；;。]+/).map(cleanStr).filter(Boolean);
  return uniqueStrings(clauses.filter((c) => WARDROBE_PHRASE_RE.test(c))).join('、');
}

const PROP_LEXICON = Object.freeze([
  ['破陶盆', ['破旧陶盆', '破陶盆', '陶盆', '破盆']],
  ['铁碗', ['铁制大碗', '铁大碗', '铁碗']],
  ['水缸', ['巨大水缸', '大水缸', '水缸']],
  ['水桶', ['大水桶', '水桶']],
  ['扁担', ['扁担']],
  ['油灯', ['煤油灯', '油灯']],
  ['灯笼', ['灯笼']],
  ['铁索', ['铁索', '铁链']],
  ['绳索', ['绳索', '麻绳']],
  ['匕首', ['匕首']],
  ['令牌', ['令牌']],
  ['玉佩', ['玉佩']],
  ['账册', ['账册', '账本']],
  ['钥匙', ['钥匙']],
  ['锄头', ['锄头']],
  ['斧头', ['斧头']],
  ['铜盆', ['铜盆']],
  ['瓷碗', ['瓷碗']],
  ['木碗', ['木碗']],
  ['酒壶', ['酒壶']],
  ['茶壶', ['茶壶']],
  ['木箱', ['木箱']],
  ['包袱', ['包袱']],
  ['雨伞', ['雨伞', '油纸伞']],
  ['拐杖', ['拐杖']],
  ['竹篙', ['竹篙']],
  ['宝剑', ['宝剑', '长剑']],
  ['短刀', ['短刀']],
  ['玉简', ['玉简']],
  ['符箓', ['符箓']],
  ['古匣', ['造化古匣', '古匣']],
]);
const PROP_MATERIAL_RE = /(黑陶|青瓷|陶|瓷|铁制|生铁|熟铁|铁|青铜|铜|木|竹|石|玉|金|银|布|麻|皮)/;
const PROP_COLOR_RE = /(黑乎乎|漆黑|黝黑|黑|灰|青灰|青|白|朱红|红|昏黄|黄|金|银|棕|褐|绿|蓝)/;
const PROP_SIZE_RE = /(巨大|庞大|硕大|一人高|大|小)/;
const PROP_WEAR_RE = /(破旧|陈旧|生锈|锈蚀|裂纹|缺口|压弯|破|旧)/;
/**
 * Deterministic prop extraction from action/scene text. Only lexicon props
 * actually mentioned are returned; material/color/size/wear come solely from
 * modifiers adjacent to the mention (or the name itself) — missing stays ''.
 */
export function extractPropsFromText(text = '') {
  const src = cleanStr(text);
  if (!src) return [];
  const found = new Map();
  for (const [name, aliases] of PROP_LEXICON) {
    for (const alias of aliases) {
      let from = 0;
      for (;;) {
        const idx = src.indexOf(alias, from);
        if (idx < 0) break;
        from = idx + alias.length;
        const before = src.slice(Math.max(0, idx - 8), idx).split(/[，。！？；：、\s]/).pop() || '';
        const after = src.slice(idx + alias.length, idx + alias.length + 4);
        const windowText = `${before}${alias}`;
        const rec = found.get(name) || { name, material: '', color: '', size: '', wear: '', firstIndex: idx };
        rec.firstIndex = Math.min(rec.firstIndex, idx);
        if (!rec.material) rec.material = (PROP_MATERIAL_RE.exec(windowText) || [])[1] || '';
        if (rec.material === '铁制') rec.material = '铁';
        if (!rec.color) rec.color = (PROP_COLOR_RE.exec(before) || [])[1] || '';
        if (!rec.size) rec.size = (PROP_SIZE_RE.exec(windowText) || [])[1] || '';
        if (!rec.wear) rec.wear = (PROP_WEAR_RE.exec(`${before}${after}`) || [])[1] || '';
        found.set(name, rec);
      }
    }
  }
  return [...found.values()]
    .sort((a, b) => a.firstIndex - b.firstIndex)
    .map(({ firstIndex, ...rest }) => rest);
}
/** Merges prop records by name, filling only missing fields (explicit cards win when listed first). */
export function mergePropRecords(records = []) {
  const byName = new Map();
  for (const r of records || []) {
    if (!r || !cleanStr(r.name)) continue;
    const name = stripAt(r.name);
    const cur = byName.get(name) || { name, material: '', color: '', size: '', wear: '' };
    for (const f of ['material', 'color', 'size', 'wear']) {
      if (!cur[f] && cleanStr(r[f])) cur[f] = cleanStr(r[f]);
    }
    byName.set(name, cur);
  }
  return [...byName.values()];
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
  if (Array.isArray(context.manifest?.characters)) lists.push(...context.manifest.characters);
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
  if (Array.isArray(context.manifest?.scenes)) lists.push(...context.manifest.scenes);
  if (Array.isArray(context.nodes)) {
    lists.push(...context.nodes.filter((n) => n && n.type === 'scene_card'));
  }

  const matches = lists.filter((item) => {
    if (!item || typeof item !== 'object') return false;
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
    // Shot refs may carry a time suffix (后山瀑布浅潭·日) for a bare scene card.
    return candidates.includes(key)
      || candidates.some((c) => key.startsWith(`${c}·`) || key.startsWith(`${c}・`));
  });
  if (matches.length <= 1) return matches[0] || null;
  // Composite (location + time bucket) match wins over bare-name first hit.
  const shotTime = cleanStr(context.sceneTimeOfDay || '');
  if (shotTime) {
    const bucket = timeBucketOf(shotTime);
    const exact = matches.find((item) => timeBucketOf(item.timeOfDay ?? item.time ?? item.data?.timeOfDay ?? '') === bucket);
    if (exact) return exact;
  }
  return matches[0];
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

  // Age: strict lookup, never fabricate. Manifest cards carry numeric age
  // and/or a free-text `lock`; both are first-class sources.
  const lockText = cleanStr(card?.lock ?? card?.data?.lock ?? '');
  let age = cleanStr(
    card?.age
      ?? card?.data?.age
      ?? card?.lockChecklist?.age
      ?? card?.data?.lockChecklist?.age
      ?? wardrobeChar?.age
      ?? ''
  );
  if (/^\d{1,3}$/.test(age)) age = `${age}岁`;
  if (!age && lockText) {
    const m = /(\d{1,3}|[一二三四五六七八九十]{1,3})\s*岁/.exec(lockText);
    if (m) age = `${m[1]}岁`;
    else if (/(?:老年|老者|老人)/.test(lockText)) age = '老年';
    else if (/(?:中年|壮年|粗壮汉子)/.test(lockText)) age = '中年';
    else if (/(?:少年|少女)/.test(lockText)) age = '少年';
    else if (/(?:青年|年轻)/.test(lockText)) age = '青年';
  }
  if (!age) age = cleanStr(card?.ageBand ?? card?.data?.ageBand ?? '');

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
      ?? ''
  ) || lockText || cleanStr(card?.description ?? card?.data?.description ?? '');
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
        ?? ''
    );
  }
  if (!outfit) {
    // Manifest wardrobe may be an array; otherwise derive clothing clauses
    // from the lock text (never copy the whole lock into outfit).
    const wardrobeRaw = card?.wardrobe ?? card?.data?.wardrobe;
    outfit = cleanStr(Array.isArray(wardrobeRaw) ? wardrobeRaw.join('、') : wardrobeRaw)
      || deriveWardrobeFromLock(lockText)
      || cleanStr(context.shotStyling ?? '');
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
  const cardTimeOfDay = cleanStr(
    card?.timeOfDay
      ?? card?.time
      ?? card?.data?.timeOfDay
      ?? card?.data?.time
      ?? card?.data?.lockChecklist?.timeOfDay
      ?? card?.lockChecklist?.timeOfDay
      ?? ''
  );
  const shotTimeOfDay = cleanStr(context.sceneTimeOfDay ?? '');
  // The shot's explicit time beats the scene card's default time: one location
  // card (后山瀑布浅潭·夜) must not relock a daytime shot to night.
  const preferShot = context.preferShotTimeOfDay !== false;
  const timeOfDay = (preferShot && shotTimeOfDay) ? shotTimeOfDay : (cardTimeOfDay || shotTimeOfDay);
  const warnings = [];
  if (shotTimeOfDay && cardTimeOfDay && timeBucketOf(shotTimeOfDay) !== timeBucketOf(cardTimeOfDay)) {
    warnings.push({
      code: 'scene_time_conflict',
      field: 'timeOfDay',
      entity: name || location || '场景',
      message: `场景「${name || location}」卡片时间「${cardTimeOfDay}」与本镜时间「${shotTimeOfDay}」冲突，已按本镜时间锁定，建议拆分时段变体场景卡`,
      cardTimeOfDay,
      shotTimeOfDay,
    });
  }
  const sceneLockText = cleanStr(card?.lock ?? card?.data?.lock ?? '');
  let anchors = formatAnchors(
    card?.anchors
      ?? card?.data?.anchors
      ?? card?.data?.lockChecklist?.anchors
      ?? card?.lockChecklist?.anchors
      ?? context.sceneAnchor
      ?? ''
  );
  if (!anchors && sceneLockText) {
    const m = /(?:空镜)?锚点\s*[：:]\s*([^\n。]+)/.exec(sceneLockText);
    if (m) anchors = uniqueStrings(m[1].split(/[/、，,]+/)).join('、');
  }
  const lighting = cleanStr(card?.lighting ?? card?.data?.lighting ?? context.sceneLighting ?? '');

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
  const canonical = `SCENE|${label}|location=${location}|time=${timeOfDay}|anchors=${anchors}${lighting ? `|lighting=${lighting}` : ''}`;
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
    lighting,
    warnings,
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
  const propInputs = Array.isArray(opts.props) ? opts.props
    : (Array.isArray(opts.manifest?.props) ? opts.manifest.props : []);
  const propLocks = mergePropRecords(propInputs.map((pr) => (typeof pr === 'string' ? { name: pr } : pr)))
    .map((pr) => resolvePropLock(pr, opts)).filter((pr) => pr.name);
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
  const sortedPropHashes = [...propLocks]
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    .map((p) => `${p.name}:${p.lockHash}`);
  const combinedCanonical = [
    sceneLock ? `S:${sceneLock.name}:${sceneLock.lockHash}` : 'S:',
    ...sortedCharHashes.map((h) => `C:${h}`),
    // Only appended when props exist: no-prop lockHash stays byte-identical.
    ...sortedPropHashes.map((h) => `P:${h}`),
  ].join('|');
  const lockHash = computeLockHash(combinedCanonical);

  const warnings = [
    ...(sceneLock ? sceneLock.missingFields : []),
    ...(sceneLock?.warnings || []),
    ...characterLocks.flatMap((c) => c.missingFields),
    ...propLocks.flatMap((p) => p.missingFields),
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

  const propInputs = mergePropRecords(
    (Array.isArray(opts.props) ? opts.props : (Array.isArray(opts.manifest?.props) ? opts.manifest.props : []))
      .map((pr) => (typeof pr === 'string' ? { name: pr } : pr)),
  );
  const resolvedProps = [];
  for (const pr of propInputs) {
    const lock = resolvePropLock(pr, opts);
    if (!lock.name) continue;
    resolvedProps.push(lock);
    if (!prompt.includes(lock.block)) missing.push({code:'unapplied_prop_lock',field:'prop_lock',entity:lock.name,
      message:`image_prompt 缺少道具「${lock.name}」的 [[PROP_LOCK]] 锁定块`});
    else checkedItems.push({entity:lock.name,field:'prop_lock',ok:true});
    if (opts.strictPropFields === true) missing.push(...lock.missingFields);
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
  const sortedPropHashes = [...resolvedProps]
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    .map((p) => `${p.name}:${p.lockHash}`);
  const lockHash = computeLockHash([
    resolvedScene ? `S:${resolvedScene.name}:${resolvedScene.lockHash}` : 'S:',
    ...sortedCharHashes.map((h) => `C:${h}`),
    ...sortedPropHashes.map((h) => `P:${h}`),
  ].join('|'));

  const contractValidation = validatePromptContracts(prompt, {
    kind: opts.contractKind || 'image',
    ...(opts.propLocks !== undefined ? { propLocks: opts.propLocks } : {}),
    ...(opts.props !== undefined ? { props: opts.props } : {}),
    ...(opts.propCount !== undefined ? { propCount: opts.propCount } : {}),
    ...(opts.hasProps !== undefined ? { hasProps: opts.hasProps } : {}),
    ...(opts.refCount !== undefined ? { refCount: opts.refCount } : {}),
    ...(opts.referenceImages !== undefined ? { referenceImages: opts.referenceImages } : {}),
    ...(opts.refSlots !== undefined ? { refSlots: opts.refSlots } : {}),
    ...(opts.isGridSheet !== undefined ? { isGridSheet: opts.isGridSheet } : {}),
    ...(opts.sheetType !== undefined ? { sheetType: opts.sheetType } : {}),
    ...(opts.era !== undefined ? { era: opts.era } : {}),
  });

  const locksOk = missing.length === 0;
  const contractsOk = contractValidation.ok;
  const allOk = locksOk && contractsOk;

  return {
    // `ok` keeps legacy lock-only meaning (see r89-07); callers that need
    // combined status should read `allOk` or check `locksOk` / `contractsOk`.
    ok: locksOk,
    locksOk,
    contractsOk,
    allOk,
    consistencyScore,
    totalChecks,
    passedChecks,
    hasCharacterLock: hasCharLockTag,
    hasSceneLock: hasSceneLockTag,
    lockHash,
    missing,
    warnings: [...missing, ...contractValidation.warnings],
    contractValidation,
    contractWarnings: contractValidation.warnings,
  };
}

/**
 * Verifies cross-shot lock consistency: the same character or scene appearing across
 * multiple shots must emit identical lockHash and block text with zero drift or omission.
 */
export function checkCrossShotLockConsistency(shotLockResults = []) {
  const byCharacter = {};
  const byScene = {};
  const byProp = {};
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

    for (const pr of (res.propLocks || [])) {
      const key = normalizeKey(pr.name);
      if (!key) continue;
      if (!byProp[key]) {
        byProp[key] = { name: pr.name, lockHash: pr.lockHash, block: pr.block, shots: [shotLabel] };
      } else {
        byProp[key].shots.push(shotLabel);
        if (byProp[key].lockHash !== pr.lockHash || byProp[key].block !== pr.block) {
          drifts.push({
            entityType: 'prop',
            name: pr.name,
            shot: shotLabel,
            expectedHash: byProp[key].lockHash,
            actualHash: pr.lockHash,
            message: `道具「${pr.name}」在 ${shotLabel} 中的锁定指纹发生漂移（${byProp[key].lockHash} -> ${pr.lockHash}）`,
          });
        }
      }
    }

    if (res.sceneLock && res.sceneLock.name) {
      // Same location at a different time bucket is a legal day->night
      // progression, not lock drift.
      const key = `${normalizeKey(res.sceneLock.name)}|${timeBucketOf(res.sceneLock.timeOfDay || '')}`;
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
    byProp,
  };
}

// ---- Deep-reference P0/P1: prop lock, scene empty-sheet, stale marking ----
export const PROP_LOCK_BLOCK_REGEX = /\[\[PROP_LOCK:[\s\S]*?\]\]/gi;
export function resolvePropLock(refOrObj, context = {}) {
  let obj = refOrObj && typeof refOrObj === 'object' ? refOrObj : { name: cleanStr(refOrObj) };
  const lookupName = stripAt(obj.name || obj.propId || obj.id || '');
  const cardLists = [
    ...(Array.isArray(context.props) ? context.props : []),
    ...(Array.isArray(context.propCards) ? context.propCards : []),
    ...(Array.isArray(context.manifest?.props) ? context.manifest.props : []),
  ];
  const card = cardLists.find((c) => c && typeof c === 'object'
    && normalizeKey(c.name || c.propId || c.id) === normalizeKey(lookupName));
  if (card && card !== obj) obj = { ...card, ...Object.fromEntries(Object.entries(obj).filter(([, v]) => cleanStr(v))) };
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
function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripNamesFromText(text, namedEntries, field, warnings, strippedTerms) {
  let out = cleanStr(text);
  if (!out || !namedEntries.length) return out;
  for (const { category, term } of namedEntries) {
    const re = new RegExp(escapeRegExp(term), 'gi');
    if (re.test(out)) {
      out = out.replace(re, '');
      strippedTerms.push({ category, term, field });
      warnings.push({
        code: 'PROP_SHEET_PROPER_NOUN_STRIPPED',
        severity: 'warning',
        category,
        term,
        field,
        message: `道具白模图已剥离${category === 'character' ? '角色' : category === 'place' ? '地点' : '组织'}专有名词「${term}」（字段：${field}）`,
      });
    }
  }
  return out
    .replace(/[（(]\s*[)）]/g, '')
    .replace(/[，,、；;]{2,}/g, '，')
    .replace(/^[，,、；;\s的]+|[，,、；;\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Builds a prop white-model reference sheet prompt with proper-noun isolation
 * (strips characterNames / placeNames / orgNames and emits warnings) and strict
 * zero-support-surface constraints (no tabletop, floor, shadow, reflection, bokeh).
 * Never labels a solo prop sheet as "次要环境元素".
 */
export function buildPropSheetPromptDetailed(prop = {}, opts = {}) {
  const characterNames = uniqueStrings([
    ...(Array.isArray(opts.characterNames) ? opts.characterNames : []),
    ...(Array.isArray(prop.characterNames) ? prop.characterNames : []),
  ].map(stripAt));
  const placeNames = uniqueStrings([
    ...(Array.isArray(opts.placeNames) ? opts.placeNames : []),
    ...(Array.isArray(prop.placeNames) ? prop.placeNames : []),
  ].map(stripAt));
  const orgNames = uniqueStrings([
    ...(Array.isArray(opts.orgNames) ? opts.orgNames : []),
    ...(Array.isArray(prop.orgNames) ? prop.orgNames : []),
  ].map(stripAt));

  const namedEntries = [
    ...characterNames.map((term) => ({ category: 'character', term })),
    ...placeNames.map((term) => ({ category: 'place', term })),
    ...orgNames.map((term) => ({ category: 'org', term })),
  ].sort((a, b) => b.term.length - a.term.length);

  const warnings = [];
  const strippedTerms = [];

  const sanitizedProp = {
    ...prop,
    name: stripNamesFromText(prop.name || prop.propId || prop.id || '', namedEntries, 'name', warnings, strippedTerms),
    material: stripNamesFromText(prop.material || '', namedEntries, 'material', warnings, strippedTerms),
    color: stripNamesFromText(prop.color || '', namedEntries, 'color', warnings, strippedTerms),
    size: stripNamesFromText(prop.size || prop.scale || '', namedEntries, 'size', warnings, strippedTerms),
    wear: stripNamesFromText(prop.wear || prop.condition || '', namedEntries, 'wear', warnings, strippedTerms),
  };
  const description = stripNamesFromText(
    prop.description || prop.notes || prop.extra || '',
    namedEntries,
    'description',
    warnings,
    strippedTerms,
  );

  const lock = resolvePropLock(sanitizedProp);
  const propLabel = lock.name || '未命名道具';
  const lines = [
    ...(lock.block ? [lock.block] : []),
    `单一无缝纯白棚拍背景单品静物，物体孤立悬浮无支撑面，无桌面、无台面、无地面、无倒影、无阴影、无景深虚化，标准产品摄影视角，边缘完整无裁切，比例准确，无手无人物，背景不承载叙事。道具：${propLabel}，材质${lock.material || '待填'}，颜色${lock.color || '待填'}，尺寸${lock.size || '待填'}${lock.wear ? `，磨损${lock.wear}` : ''}${description ? `，特征：${description}` : ''}。No text, no watermark, no tabletop, no floor, no shadow, no reflection, no bokeh.`,
  ];

  return {
    prompt: lines.join('\n'),
    lock,
    warnings,
    strippedTerms,
  };
}

export function buildPropSheetPrompt(prop = {}, opts = {}) {
  const detailed = buildPropSheetPromptDetailed(prop, opts);
  if (opts && opts.detailed === true) return detailed;
  return detailed.prompt;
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

/* ---------------------------------------------------------------------------
 * Prompt 契约三件（单一事实来源 SSOT / R89 P1 + R92 门控收口）
 *  1. 道具真实比例与角色唯一主焦点铁律（仅 propLocks.length > 0 注入，含时代自适应尺度 + 现代套话检出）
 *  2. 多参考图防分屏负向词（仅 refCount > 1 && !isGridSheet 注入，机检兼容 {{ref N}} 与英文 no split panels）
 *  3. 同镜首帧→尾帧运镜演化（static 固定镜豁免；并提供 buildLastFramePrompt 纯函数）
 * ------------------------------------------------------------------------- */

export const PROMPT_CONTRACTS = Object.freeze({
  propScaleSecondary: Object.freeze({
    id: 'prop_scale_secondary',
    label: '道具真实比例与次要元素铁律',
    appliesTo: Object.freeze(['image', 'video']),
    text: '道具真实比例铁律：道具严格按真实物理尺寸比例与人物手部及身形比例呈现，严禁夸大畸变或反客为主；角色为唯一首要视觉焦点，次要元素与背景物件保持克制，不抢主体视觉焦点。',
  }),
  antiSplitScreen: Object.freeze({
    id: 'anti_split_screen',
    label: '多参考图防分屏负向词',
    appliesTo: Object.freeze(['image', 'video']),
    text: '多参考图防分屏：禁止分屏、拼贴、多宫格、画框与边框分割，[图N] 只作参考不拼版，保持单一完整画幅。',
  }),
  firstToLastMotion: Object.freeze({
    id: 'first_to_last_motion',
    label: '同镜首帧→尾帧运镜演化',
    appliesTo: Object.freeze(['video']),
    text: '首帧→尾帧运镜演化：镜头从首帧机位连续运镜演化到尾帧落点，主体动作与视线连贯衔接，防定格、防跳切、不突然中断。',
  }),
});

const ANCIENT_ERA_RE = /(?:古代|古装|古风|仙侠|武侠|修仙|玄幻|宫廷|江湖|宗门|汉服|长衫|长袍|短打|客栈|大殿|驿站|案几|书卷|竹简|衙门|朝堂|前朝|ancient|period|wuxia|xianxia|dynasty|historical)/i;
const MODERN_ERA_RE = /(?:现代|当代|都市|写字楼|电梯|地铁|高铁|办公室|公寓|商场|咖啡馆|学校|医院|街道|汽车|赛博|未来|科幻|modern|contemporary|urban|cyberpunk|sci[- ]?fi)/i;

/**
 * Detects era hint ('ancient' | 'modern' | 'unknown') from explicit tag or text.
 */
export function detectEraFromText(text = '') {
  const src = cleanStr(text);
  if (!src) return 'unknown';
  const isAncient = ANCIENT_ERA_RE.test(src);
  const isModern = MODERN_ERA_RE.test(src);
  if (isAncient && !isModern) return 'ancient';
  if (isModern && !isAncient) return 'modern';
  if (/^(?:ancient|period|wuxia|xianxia|historical|古装|古代|古风)$/i.test(src)) return 'ancient';
  if (/^(?:modern|contemporary|urban|sci[- ]?fi|现代|都市|当代)$/i.test(src)) return 'modern';
  return 'unknown';
}

const MODERN_PROP_BOILERPLATE_PATTERNS = Object.freeze([
  { id: 'inch_on_coffee_table', label: '英寸平放于茶几上', regex: /\d*\s*英寸(?:的)?[^，。；\n]{0,12}(?:平放|摆放|置于|放在)(?:于|在)?茶几上/gi },
  { id: 'remote_control', label: '遥控器', regex: /遥控器/g },
  { id: 'lcd_tv', label: '液晶电视', regex: /(?:液晶电视|智能电视|电视机)/g },
  { id: 'coffee_table', label: '茶几', regex: /现代茶几|玻璃茶几|茶几上/g },
  { id: 'smartphone', label: '智能手机', regex: /(?:智能手机|iPhone|手机屏幕|充电器|数据线)/gi },
  { id: 'appliance_misc', label: '现代家电', regex: /(?:微波炉|电饭煲|空调遥控|路由器|Wi[- ]?Fi|蓝牙音箱)/gi },
]);

/**
 * Detects modern prop boilerplate phrases that often leak from generic templates
 * into period/ancient shots.
 */
export function detectModernPropBoilerplate(text = '') {
  const src = cleanStr(text);
  if (!src) return { hasHits: false, hits: [], matches: [] };
  const matches = [];
  for (const pat of MODERN_PROP_BOILERPLATE_PATTERNS) {
    const found = src.match(pat.regex);
    if (found && found.length > 0) {
      for (const m of found) {
        matches.push({ id: pat.id, label: pat.label, text: m });
      }
    }
  }
  return {
    hasHits: matches.length > 0,
    hits: uniqueStrings(matches.map((m) => m.text)),
    matches,
  };
}

/**
 * Strips cross-era modern prop boilerplate from text (preserving all appearance
 * words and surrounding sentences).
 */
export function stripModernPropBoilerplate(text = '') {
  let out = cleanStr(text);
  const removed = [];
  if (!out) return { text: '', removed };
  for (const pat of MODERN_PROP_BOILERPLATE_PATTERNS) {
    const re = new RegExp(pat.regex.source, pat.regex.flags);
    out = out.replace(re, (m) => {
      removed.push(m);
      return '';
    });
  }
  out = out
    .replace(/[，,、；;]{2,}/g, '，')
    .replace(/^[，,、；;\s]+|[，,、；;\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return { text: out, removed: uniqueStrings(removed) };
}

/**
 * Compiles an era-adaptive prop scale & character-focus contract line.
 */
export function formatPropScaleContract({ era = '', propNames = [], contextText = '' } = {}) {
  const resolvedEra = detectEraFromText(era || '') !== 'unknown'
    ? detectEraFromText(era)
    : detectEraFromText(contextText);
  const propHint = Array.isArray(propNames) && propNames.length > 0
    ? `（${uniqueStrings(propNames).slice(0, 4).join('、')}）`
    : '';
  const scaleGuide = resolvedEra === 'ancient'
    ? '按古代案几、书卷、器皿与掌心真实物理尺度自然陈设或持握，严禁无故立起或夸大占主导'
    : resolvedEra === 'modern'
      ? '按现代桌面、边桌、手掌与日常物件真实物理比例自然放置或持握，严禁夸张放大占主导'
      : '严格按真实物理尺寸比例与人物手部及身形比例呈现，严禁夸大畸变或反客为主';
  return `道具真实比例铁律${propHint}：道具${scaleGuide}；角色为唯一首要视觉焦点，次要元素与背景物件保持克制，不抢主体视觉焦点。`;
}

const GRID_SHEET_RE = /(?:四视图|三视图|九宫格|多视图|多宫格|设定表|角色设定图|场景设定图|turnaround|character\s*sheet|scene\s*sheet|grid\s*sheet|model\s*sheet|ref\s*sheet|4[- ]?view|9[- ]?grid)/i;

/**
 * Detects whether the current generation target is a multi-panel reference/grid
 * sheet (where anti-split rules would conflict with the intended layout).
 */
export function isGridSheetContext(ctx = {}) {
  if (!ctx || typeof ctx !== 'object') return false;
  if (ctx.isGridSheet === true || ctx.gridSheet === true || ctx.isSheet === true) return true;
  if (ctx.isGridSheet === false) return false;
  const sheetType = cleanStr(ctx.sheetType || '');
  if (sheetType && /(?:character|scene|prop|turnaround|four_view|nine_grid|grid|sheet)/i.test(sheetType)) return true;
  const probe = [ctx.camera, ctx.composition, ctx.shotType, ctx.prompt, ctx.title].filter(Boolean).join(' ');
  return GRID_SHEET_RE.test(probe);
}

const STATIC_CAMERA_EXACT_RE = /(?:static|fixed|locked[-_\s]*off|tripod|固定|定格|静止|机位不动|三脚架固定)/i;
const DYNAMIC_CAMERA_RE = /(?:push|pull|dolly|zoom|pan|tilt|track|orbit|arc|handheld|shake|whip|推镜|缓推|推进|急推|前推|慢推|推近|拉镜|后拉|拉远|拉出|退镜|慢拉|缓拉|横摇|摇镜|左摇|右摇|平摇|平移|纵摇|跟拍|横移|环绕|弧线|绕拍|手持|晃动|微摇|摇晃|旋转)/i;

/**
 * Canonical movement classifier: 'push' | 'pull' | 'handheld' | 'pan' | 'orbit' | 'static'.
 */
export function normalizeMovementType(raw = '') {
  const s = cleanStr(raw);
  if (!s) return 'static';
  if (/(?:orbit|arc|环绕|弧线|绕拍|旋转镜)/i.test(s)) return 'orbit';
  if (/(?:handheld|shake|手持|晃动|摇晃|颤动)/i.test(s)) return 'handheld';
  if (/(?:push(?:[-_\s]*in)?|dolly[-_\s]*in|zoom[-_\s]*in|缓推|推进|推镜|急推|前推|慢推|推近|拉近)/i.test(s)) return 'push';
  if (/(?:pull(?:[-_\s]*out)?|dolly[-_\s]*out|zoom[-_\s]*out|拉镜|后拉|拉远|拉出|退镜|慢拉|缓拉)/i.test(s)) return 'pull';
  if (/(?:pan|tilt|track(?:ing)?|whip|横摇|摇镜|左摇|右摇|平摇|平移|纵摇|俯仰摇|横移|跟拍|微摇)/i.test(s)) return 'pan';
  if (STATIC_CAMERA_EXACT_RE.test(s)) return 'static';
  return 'static';
}

/**
 * Returns true when camera/movement describes a static locked-off shot.
 * Compound moving labels like "固定视角缓推" return false.
 */
export function isStaticCamera(cameraOrMovement = '') {
  const s = cleanStr(cameraOrMovement);
  if (!s) return false;
  if (DYNAMIC_CAMERA_RE.test(s)) return false;
  return STATIC_CAMERA_EXACT_RE.test(s);
}

/**
 * 基于 SSOT 构造首帧→尾帧运镜演化契约句（可带入本镜真实起止机位描述）。
 * static 固定镜豁免：返回 ''，避免与“固定机位”语义自相矛盾。
 */
export function formatFirstToLastMotionRule({
  startCamera = '',
  endCamera = '',
  evolution = '',
  movement = '',
  isStatic = undefined,
} = {}) {
  const start = cleanStr(startCamera);
  const end = cleanStr(endCamera);
  const evo = cleanStr(evolution);
  const move = cleanStr(movement);

  const staticExempt = isStatic === true
    || (
      isStatic !== false
      && !evo
      && (!end || end === start)
      && (isStaticCamera(move) || (!move && isStaticCamera(start)))
    );
  if (staticExempt) return '';

  if (evo) {
    return `首帧→尾帧运镜演化：${evo}，主体动作与视线连贯衔接，防定格、防跳切、不突然中断。`;
  }
  if (start && end && start !== end) {
    return `首帧→尾帧运镜演化：镜头从首帧（${start}）连续运镜演化到尾帧（${end}），主体动作与视线连贯衔接，防定格、防跳切、不突然中断。`;
  }
  if (start) {
    return `首帧→尾帧运镜演化：镜头从首帧（${start}）连续运镜演化到尾帧落点，主体动作与视线连贯衔接，防定格、防跳切、不突然中断。`;
  }
  return PROMPT_CONTRACTS.firstToLastMotion.text;
}

function resolveContractGating(ctx = {}) {
  const hasPropSignal = ctx.propLocks !== undefined
    || ctx.props !== undefined
    || ctx.propCount !== undefined
    || ctx.hasProps !== undefined;
  let propCount = 0;
  if (Array.isArray(ctx.propLocks)) propCount = ctx.propLocks.length;
  else if (Array.isArray(ctx.props)) propCount = ctx.props.length;
  else if (Number.isFinite(Number(ctx.propCount))) propCount = Number(ctx.propCount);
  else if (ctx.hasProps === true) propCount = 1;
  const needPropScale = hasPropSignal ? propCount > 0 : false;

  const hasRefSignal = ctx.refCount !== undefined
    || ctx.referenceImages !== undefined
    || ctx.refSlots !== undefined
    || ctx.isGridSheet !== undefined
    || ctx.gridSheet !== undefined
    || ctx.isSheet !== undefined
    || ctx.sheetType !== undefined;
  let refCount = 0;
  if (ctx.refCount !== undefined && Number.isFinite(Number(ctx.refCount))) refCount = Number(ctx.refCount);
  else if (Array.isArray(ctx.referenceImages)) refCount = ctx.referenceImages.length;
  else if (Array.isArray(ctx.refSlots)) refCount = ctx.refSlots.length;
  const isGridSheet = isGridSheetContext(ctx);
  const needAntiSplit = refCount > 1 && !isGridSheet;

  const hasStaticSignal = ctx.isStatic !== undefined
    || ctx.movement !== undefined
    || ctx.camera !== undefined
    || ctx.startCamera !== undefined;
  const evo = cleanStr(ctx.evolution || '');
  const start = cleanStr(ctx.startCamera || ctx.camera || '');
  const end = cleanStr(ctx.endCamera || '');
  const isStatic = ctx.isStatic === true
    || (
      ctx.isStatic !== false
      && !evo
      && (!end || end === start)
      && (isStaticCamera(ctx.movement || '') || (!cleanStr(ctx.movement || '') && isStaticCamera(start)))
    );
  const needFirstToLast = !isStatic;

  return {
    hasPropSignal,
    propCount,
    needPropScale,
    hasRefSignal,
    refCount,
    isGridSheet,
    needAntiSplit,
    hasStaticSignal,
    isStatic,
    needFirstToLast,
  };
}

/**
 * 返回指定提示词类型（'image' | 'video'）的门控后契约模板行数组（SSOT）。
 * - ① 道具真实比例：仅 propLocks.length > 0（或 props/propCount>0/hasProps:true）注入
 * - ② 防分屏负向词：仅 refCount > 1 && !isGridSheet 注入
 * - ③ 首帧→尾帧演化：仅 kind === 'video' 且非 static 固定镜注入
 */
export function getPromptContractLines(kind = 'image', ctx = {}) {
  const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};
  const gate = resolveContractGating(safeCtx);
  const lines = [];

  if (gate.needPropScale) {
    const useEraForm = Boolean(cleanStr(safeCtx.era || '') || (Array.isArray(safeCtx.propNames) && safeCtx.propNames.length > 0) || cleanStr(safeCtx.contextText || ''));
    lines.push(useEraForm
      ? formatPropScaleContract({
        era: safeCtx.era || '',
        propNames: safeCtx.propNames || [],
        contextText: safeCtx.contextText || '',
      })
      : PROMPT_CONTRACTS.propScaleSecondary.text);
  }

  if (gate.needAntiSplit) {
    lines.push(PROMPT_CONTRACTS.antiSplitScreen.text);
  }

  if (kind === 'video' && gate.needFirstToLast) {
    const motionLine = formatFirstToLastMotionRule(safeCtx);
    if (motionLine) lines.push(motionLine);
  }

  return lines;
}

const LAST_FRAME_EVOLUTION_MATRIX = Object.freeze({
  push: Object.freeze({
    subtle: '主体在画幅中的占比小幅增大，背景透视轻微压缩，主体五官/姿态保持连贯',
    moderate: '主体占比明显增大、景别收紧一档，背景纵深压缩并略微收窄两侧环境',
    strong: '镜头大幅推进至更近景别，主体成为压迫性视觉中心，背景强烈压缩、边缘元素自然出画',
  }),
  pull: Object.freeze({
    subtle: '主体略微缩小，周边紧邻环境开始展露，保持空间轴线连续',
    moderate: '主体占比明显减小、景别放宽一档，周围环境锚点与空间关系展开',
    strong: '镜头大幅拉远至全景/远景尺度，大范围环境元素入画，突出人物与空间纵深关系',
  }),
  handheld: Object.freeze({
    subtle: '机位呈现轻微呼吸式偏移，构图中心微幅松动，保持临场自然感',
    moderate: '机位产生自然手持偏移与微倾，主体相对画幅位置有轻微位移呼吸',
    strong: '连续手持跟移带来明显视角偏移与景别浮动，边缘元素动态微变，强化纪实动感',
  }),
  pan: Object.freeze({
    subtle: '机位小幅摇移，一侧画幅边缘元素略微进出，视线方向自然过渡',
    moderate: '机位平稳横摇/移镜，原侧边缘元素出画、新侧环境锚点清晰入画',
    strong: '大幅度摇移完成空间或主体重心转移，起落画幅背景布局明显切换',
  }),
  orbit: Object.freeze({
    subtle: '机位小幅弧线环绕，主体侧脸与肩部透视轻转，前景微有视差',
    moderate: '机位绕主体中幅弧线移动，主体受光面与前后景视差明显重组',
    strong: '大角度弧线环绕切换至新象限视角，背景方位全面转换，保持主体形态连续',
  }),
  static: Object.freeze({
    static: '固定机位稳定取景，豁免强制景别演化；仅允许主体呼吸微动、衣袂轻摆及光影细微延续',
  }),
});

/**
 * Pure function: compiles a same-shot last-frame still-image prompt from the
 * shot and movement × durationSec framing evolution mapping.
 * Deliberately does NOT enforce a 100%-identical-composition hard lock so
 * camera motion has realistic breathing room while preserving identity/scene locks.
 */
export function buildLastFramePrompt(shot = {}, opts = {}) {
  const s = shot && typeof shot === 'object' ? shot : {};
  const rawMove = cleanStr(opts.movement || s.movement || s.camera || s.shotType || s.shot_type || '');
  const movement = normalizeMovementType(rawMove);
  const durRaw = Number(opts.durationSec ?? s.durationSec ?? s.duration ?? 4);
  const durationSec = Number.isFinite(durRaw) && durRaw > 0 ? durRaw : 4;
  const isStatic = movement === 'static';
  const intensityTier = isStatic
    ? 'static'
    : durationSec <= 3
      ? 'subtle'
      : durationSec <= 6
        ? 'moderate'
        : 'strong';

  const evolutionRule = LAST_FRAME_EVOLUTION_MATRIX[movement][intensityTier];
  const startCamera = cleanStr(opts.startCamera || s.camera || s.shotSize || '首帧机位');
  const endCamera = cleanStr(opts.endCamera || s.endFrameCamera || (isStatic ? startCamera : `${startCamera}→${movement}落点`));

  const locksPreserved = [];
  const firstPrompt = cleanStr(opts.firstFramePrompt || s.image_prompt || '');
  if (firstPrompt) {
    const existingLocks = firstPrompt.match(/\[\[(?:SCENE_LOCK|CHAR_LOCK|PROP_LOCK):[\s\S]*?\]\]/gi) || [];
    locksPreserved.push(...uniqueStrings(existingLocks));
  }
  const sceneText = cleanStr(s.scene || s.location || opts.scene || '');
  const chars = Array.isArray(s.characters)
    ? uniqueStrings(s.characters.map((c) => (typeof c === 'string' ? c : c?.name || '')).filter(Boolean))
    : [];
  const endAction = cleanStr(opts.endAction || s.endAction || s.exitAction || s.action || s.firstFrameAction || '');
  const lighting = cleanStr(opts.lighting || s.lighting || s.lighting_style || s.atmosphere || '');

  const lines = [
    '[尾帧静态画面 / last_frame_prompt]',
    ...locksPreserved,
    ...(sceneText ? [`场景锚点：${sceneText}`] : []),
    ...(chars.length > 0 ? [`出场人物：${chars.join(' ')}`] : []),
    `运镜与时长：${movement} × ${durationSec}s（强度档：${intensityTier}，起：${startCamera} → 落：${endCamera}）`,
    `景别演化指引：${evolutionRule}`,
    ...(endAction ? [`尾帧落点姿态：${endAction}`] : []),
    ...(lighting ? [`光影延续：${lighting}`] : []),
    isStatic
      ? '尾帧约束：保持角色外貌服装与场景核心锚点连续一致，固定机位静止落点，无多余动态残影。'
      : '尾帧约束：保持角色外貌服装、核心站位关系与场景锚点连续一致，允许随运镜自然产生景别、视差与背景元素进出变化（不做死板同构图锁死），无动态残影与过程拖影。',
  ];

  const refCount = Number.isFinite(Number(opts.refCount)) ? Number(opts.refCount) : (chars.length + (sceneText ? 1 : 0) + (firstPrompt ? 1 : 0));
  const propCount = Array.isArray(opts.propLocks)
    ? opts.propLocks.length
    : (Array.isArray(s.props) ? s.props.length : 0);
  const contractLines = getPromptContractLines('image', {
    propCount,
    refCount,
    isGridSheet: isGridSheetContext({ ...opts, camera: rawMove }),
    era: opts.era || s.era || '',
    contextText: [sceneText, endAction].filter(Boolean).join(' '),
  });
  lines.push(...contractLines);

  return {
    movement,
    durationSec,
    intensityTier,
    isStatic,
    evolutionRule,
    endFrameGuidance: evolutionRule,
    startCamera,
    endCamera,
    locksPreserved,
    prompt: lines.join('\n'),
  };
}

const PROP_REAL_SCALE_RE = /(?:道具.{0,16}(?:真实.{0,6}比例|真实尺寸|物理尺寸|物理尺度|尺寸比例)|真实物理尺寸比例|真实物理尺度|真实尺寸比例)/;
const SECONDARY_ELEMENT_RE = /(?:次要元素|背景物件|次要物件).{0,16}(?:不抢|克制|弱化|不压过|主次分明)/;
const ANTI_SPLIT_NEG_RE = /(?:禁止|严禁|无|避免|防).{0,12}(?:分屏|拼贴|多宫格|宫格|拼版|边框)|\bno\s+(?:split\s+panels?|side-by-side(?:\s+layout)?|collage|diptych|triptych|grid\s+layout|multiple\s+panels|comparison\s+view|composite\s+image)\b/i;
const ANTI_SPLIT_TERMS = ['分屏', '拼贴', '多宫格', '边框'];
const ANTI_SPLIT_EN_TERMS = [
  'split panel', 'side-by-side', 'collage', 'diptych', 'triptych',
  'grid layout', 'multiple panels', 'comparison view', 'composite image', 'two images in one frame',
];
const REF_ONLY_RE = /(?:\[图\s*(?:N|\d+)\]|图\s*(?:N|\d+)|参考图|\{\{\s*ref\s*(?:N|\d+)\s*\}\}).{0,20}(?:只作|仅作|仅用于|不拼版|不拼贴|参考|only\s+as\s+ref|for\s+reference|no\s+collage|no\s+split)/i;
const EN_NO_SPLIT_PANELS_RE = /\bno\s+split\s+panels?\b/i;
const FIRST_TO_LAST_EVO_RE = /(?:首帧\s*(?:→|->|到|至)\s*尾帧|从首帧.{0,20}尾帧).{0,24}(?:运镜|演化|过渡|衔接|连续)|运镜演化/;
const MOTION_CONT_RE = /(?:连续|连贯|衔接)/;
const ANTI_FREEZE_CUT_RE = /(?:防定格|禁止定格|严禁定格|不定格|防跳切|禁止跳切|严禁跳切|不跳切|防冻结)/;

/**
 * 机检 prompt 契约三件是否存在；缺失时返回明确警告（不阻塞生成，ok=false）。
 * - opts.kind: 'image'（查 ①②）| 'video'（查 ①②③）| 'both'（默认，查 ①②③）
 * - 可选门控参数（传入时生效，未传时维持全量校验兼容旧调用）：
 *   propLocks/props/propCount/hasProps、refCount/referenceImages/refSlots/isGridSheet、
 *   isStatic/movement/camera/startCamera
 * - 额外检测跨时代现代道具套话（当 era 为 ancient/period 或 checkModernProps:true 时告警）
 */
export function validatePromptContracts(text = '', opts = {}) {
  const kind = cleanStr(opts.kind || 'both').toLowerCase();
  const src = cleanStr(text);
  const gate = resolveContractGating(opts);

  const required = [];
  if (!gate.hasPropSignal || gate.needPropScale) {
    required.push('prop_scale_secondary');
  }
  if (!gate.hasRefSignal || gate.needAntiSplit) {
    required.push('anti_split_screen');
  }
  if (kind !== 'image' && (!gate.hasStaticSignal || gate.needFirstToLast)) {
    required.push('first_to_last_motion');
  }

  const checks = {};
  const warnings = [];

  if (required.includes('prop_scale_secondary')) {
    const hasPropScale = PROP_REAL_SCALE_RE.test(src);
    const hasSecondaryRule = SECONDARY_ELEMENT_RE.test(src);
    const missingParts = [];
    if (!hasPropScale) missingParts.push('prop_real_scale');
    if (!hasSecondaryRule) missingParts.push('secondary_non_competing');
    const passed = missingParts.length === 0;
    checks.prop_scale_secondary = { ok: passed, hasPropScale, hasSecondaryRule, missingParts };
    if (!passed) {
      warnings.push({
        code: 'contract_missing_prop_scale_secondary',
        severity: 'warning',
        contractId: PROMPT_CONTRACTS.propScaleSecondary.id,
        missingParts,
        message: `缺少「${PROMPT_CONTRACTS.propScaleSecondary.label}」（缺失：${missingParts.join('、')}）——应写明道具按真实尺寸比例且次要元素不抢主体`,
      });
    }
  }

  if (required.includes('anti_split_screen')) {
    const hasNegDirective = ANTI_SPLIT_NEG_RE.test(src);
    const lowerSrc = src.toLowerCase();
    const matchedZh = ANTI_SPLIT_TERMS.filter((t) => src.includes(t));
    const matchedEn = ANTI_SPLIT_EN_TERMS.filter((t) => lowerSrc.includes(t));
    const matchedTerms = [...matchedZh, ...matchedEn];
    const hasRefOnly = REF_ONLY_RE.test(src) || EN_NO_SPLIT_PANELS_RE.test(src);
    const missingParts = [];
    if (!hasNegDirective || matchedTerms.length < 2) missingParts.push('anti_split_negative_terms');
    if (!hasRefOnly) missingParts.push('ref_slot_no_collage');
    const passed = missingParts.length === 0;
    checks.anti_split_screen = { ok: passed, hasNegDirective, matchedTerms, hasRefOnly, missingParts };
    if (!passed) {
      warnings.push({
        code: 'contract_missing_anti_split_screen',
        severity: 'warning',
        contractId: PROMPT_CONTRACTS.antiSplitScreen.id,
        missingParts,
        message: `缺少「${PROMPT_CONTRACTS.antiSplitScreen.label}」（缺失：${missingParts.join('、')}）——应禁止分屏/拼贴/多宫格/边框并声明 [图N]/{{ref N}} 只作参考不拼版`,
      });
    }
  }

  if (required.includes('first_to_last_motion')) {
    const hasEvolution = FIRST_TO_LAST_EVO_RE.test(src);
    const hasContinuity = MOTION_CONT_RE.test(src);
    const hasAntiFreezeCut = ANTI_FREEZE_CUT_RE.test(src);
    const missingParts = [];
    if (!hasEvolution) missingParts.push('first_to_last_evolution');
    if (!hasContinuity) missingParts.push('continuous_action');
    if (!hasAntiFreezeCut) missingParts.push('anti_freeze_anti_jumpcut');
    const passed = missingParts.length === 0;
    checks.first_to_last_motion = { ok: passed, hasEvolution, hasContinuity, hasAntiFreezeCut, missingParts };
    if (!passed) {
      warnings.push({
        code: 'contract_missing_first_to_last_motion',
        severity: 'warning',
        contractId: PROMPT_CONTRACTS.firstToLastMotion.id,
        missingParts,
        message: `缺少「${PROMPT_CONTRACTS.firstToLastMotion.label}」（缺失：${missingParts.join('、')}）——应描述镜头如何从首帧演化到尾帧、主体动作连续、防定格防跳切`,
      });
    }
  }

  const detectedEra = detectEraFromText(opts.era || '') !== 'unknown'
    ? detectEraFromText(opts.era)
    : detectEraFromText(`${opts.contextText || ''} ${src}`);
  if (opts.checkModernProps === true || detectedEra === 'ancient') {
    const mp = detectModernPropBoilerplate(src);
    checks.modern_prop_boilerplate = { ok: !mp.hasHits, era: detectedEra, hits: mp.hits };
    if (mp.hasHits) {
      warnings.push({
        code: 'modern_prop_boilerplate',
        severity: 'warning',
        era: detectedEra,
        hits: mp.hits,
        message: `检测到跨时代现代道具套话：${mp.hits.join('、')}（古代/古风场景应剥离或改写为符合时代的器物）`,
      });
    }
  }

  return {
    ok: warnings.length === 0,
    kind,
    required,
    checks,
    warnings,
    missingCodes: warnings.map((w) => w.code),
  };
}
