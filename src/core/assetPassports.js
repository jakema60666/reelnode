/**
 * ReelNode - assetPassports.js
 * 服装 / 道具护照（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 服装（costume）与道具（prop）护照：锁定描述、参考图、版本。
 * 2. looks 造型子实体：挂在护照下，引用护照内的图片，不得引用外部图。
 * 3. 导入即复制隔离：从资产库导入项目时深拷贝，之后改库不影响项目副本，
 *    改项目副本也不回写资产库（副本带 sourcePassportId / sourceVersion 溯源）。
 * 4. 删除被引用图拦截：图片仍被镜头引用时拒绝删除，并列出引用它的镜头。
 */

export const ASSET_PASSPORT_SCHEMA_VERSION = '1.0.0';

export const PASSPORT_KINDS = Object.freeze(['costume', 'prop']);

export const PASSPORT_KIND_LABELS = Object.freeze({
  costume: '服装',
  prop: '道具',
});

const KIND_ALIASES = Object.freeze({
  costume: 'costume',
  wardrobe: 'costume',
  outfit: 'costume',
  clothing: 'costume',
  '服装': 'costume',
  prop: 'prop',
  props: 'prop',
  '道具': 'prop',
});

export const ASSET_PASSPORT_DIAGNOSTIC_CODES = Object.freeze({
  PASSPORT_ID_MISSING: 'PASSPORT_ID_MISSING',
  PASSPORT_KIND_INVALID: 'PASSPORT_KIND_INVALID',
  PASSPORT_NAME_MISSING: 'PASSPORT_NAME_MISSING',
  IMAGE_ID_MISSING: 'IMAGE_ID_MISSING',
  IMAGE_DUPLICATE_ID: 'IMAGE_DUPLICATE_ID',
  IMAGE_NOT_FOUND: 'IMAGE_NOT_FOUND',
  IMAGE_REFERENCED: 'IMAGE_REFERENCED',
  LOOK_ID_MISSING: 'LOOK_ID_MISSING',
  LOOK_DUPLICATE_ID: 'LOOK_DUPLICATE_ID',
  LOOK_NOT_FOUND: 'LOOK_NOT_FOUND',
  LOOK_IMAGE_UNKNOWN: 'LOOK_IMAGE_UNKNOWN',
  IMPORT_ID_CONFLICT: 'IMPORT_ID_CONFLICT',
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => deepClone(item));
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function diagnostic(code, message, details = {}) {
  return { code, severity: 'error', message, ...details };
}

export function normalizePassportKind(kind) {
  return KIND_ALIASES[cleanString(kind).toLowerCase()] ?? KIND_ALIASES[cleanString(kind)] ?? null;
}

function normalizeImage(image, index) {
  if (typeof image === 'string') {
    return { id: `img_${index + 1}`, ref: image, role: 'reference' };
  }
  const src = isPlainObject(image) ? image : {};
  return {
    ...deepClone(src),
    id: cleanString(src.id ?? src.imageId ?? ''),
    ref: cleanString(src.ref ?? src.assetRef ?? src.url ?? src.path ?? ''),
    role: cleanString(src.role ?? 'reference') || 'reference',
  };
}

function normalizeLook(look, passportId, index) {
  const src = isPlainObject(look) ? look : {};
  const imageIds = Array.isArray(src.imageIds)
    ? src.imageIds.map(cleanString).filter(Boolean)
    : cleanString(src.imageId)
      ? [cleanString(src.imageId)]
      : [];
  return {
    ...deepClone(src),
    id: cleanString(src.id ?? src.lookId ?? ''),
    passportId,
    name: cleanString(src.name ?? `造型${index + 1}`),
    description: cleanString(src.description ?? ''),
    imageIds,
    fields: isPlainObject(src.fields) ? deepClone(src.fields) : {},
  };
}

/**
 * 校验并规范化一份护照。返回 { ok, passport, diagnostics }，passport 深冻结。
 */
export function createAssetPassport(input = {}) {
  if (!isPlainObject(input)) throw new TypeError('createAssetPassport input must be an object');
  const diagnostics = [];
  const id = cleanString(input.id ?? input.passportId ?? '');
  const kind = normalizePassportKind(input.kind ?? input.type ?? '');
  const name = cleanString(input.name ?? '');

  if (!id) diagnostics.push(diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.PASSPORT_ID_MISSING, '护照缺少 id'));
  if (!kind) {
    diagnostics.push(diagnostic(
      ASSET_PASSPORT_DIAGNOSTIC_CODES.PASSPORT_KIND_INVALID,
      `护照类型无效：「${cleanString(input.kind ?? input.type ?? '')}」，仅允许 costume（服装）/ prop（道具）`,
      { passportId: id || null },
    ));
  }
  if (!name) diagnostics.push(diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.PASSPORT_NAME_MISSING, '护照缺少名称', { passportId: id || null }));

  const rawImages = Array.isArray(input.images) ? input.images : [];
  const images = rawImages.map(normalizeImage);
  const imageIds = new Set();
  for (const image of images) {
    if (!image.id) {
      diagnostics.push(diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.IMAGE_ID_MISSING, `护照「${name || id}」有图片缺少 id`, { passportId: id || null }));
    } else if (imageIds.has(image.id)) {
      diagnostics.push(diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.IMAGE_DUPLICATE_ID, `护照「${name || id}」图片 id 重复：${image.id}`, { passportId: id || null, imageId: image.id }));
    }
    imageIds.add(image.id);
  }

  const rawLooks = Array.isArray(input.looks) ? input.looks : [];
  const looks = rawLooks.map((look, i) => normalizeLook(look, id, i));
  const lookIds = new Set();
  for (const look of looks) {
    if (!look.id) {
      diagnostics.push(diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.LOOK_ID_MISSING, `护照「${name || id}」有造型缺少 id`, { passportId: id || null }));
    } else if (lookIds.has(look.id)) {
      diagnostics.push(diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.LOOK_DUPLICATE_ID, `护照「${name || id}」造型 id 重复：${look.id}`, { passportId: id || null, lookId: look.id }));
    }
    lookIds.add(look.id);
    for (const imageId of look.imageIds) {
      if (!imageIds.has(imageId)) {
        diagnostics.push(diagnostic(
          ASSET_PASSPORT_DIAGNOSTIC_CODES.LOOK_IMAGE_UNKNOWN,
          `造型「${look.name}」(${look.id}) 引用了护照外图片：${imageId}`,
          { passportId: id || null, lookId: look.id || null, imageId },
        ));
      }
    }
  }

  const passport = {
    ...deepClone(input),
    schemaVersion: ASSET_PASSPORT_SCHEMA_VERSION,
    id,
    kind,
    kindLabel: kind ? PASSPORT_KIND_LABELS[kind] : null,
    name,
    description: cleanString(input.description ?? ''),
    locks: Array.isArray(input.locks) ? deepClone(input.locks) : [],
    images,
    looks,
    version: Number.isFinite(input.version) ? input.version : 1,
    sourcePassportId: cleanString(input.sourcePassportId ?? '') || null,
    sourceVersion: Number.isFinite(input.sourceVersion) ? input.sourceVersion : null,
  };
  delete passport.type;

  return deepFreeze({ ok: diagnostics.length === 0, passport, diagnostics });
}

export function validateAssetPassport(input = {}) {
  const { ok, diagnostics } = createAssetPassport(input);
  return deepFreeze({ ok, diagnostics });
}

function asPassport(input) {
  // 已规范化的护照直接深拷贝使用；原始输入先走 createAssetPassport 校验。
  if (isPlainObject(input) && input.schemaVersion === ASSET_PASSPORT_SCHEMA_VERSION) {
    return { ok: true, passport: deepClone(input), diagnostics: [] };
  }
  const created = createAssetPassport(isPlainObject(input) ? input : {});
  return { ok: created.ok, passport: deepClone(created.passport), diagnostics: [...created.diagnostics] };
}

/**
 * 给护照新增造型子实体。look.imageIds 只能引用护照已有图片。
 */
export function addLook(passportInput, lookInput = {}) {
  const base = asPassport(passportInput);
  if (!base.ok) return deepFreeze({ ok: false, passport: deepFreeze(base.passport), look: null, diagnostics: base.diagnostics });
  const passport = base.passport;
  const look = normalizeLook(lookInput, passport.id, passport.looks.length);
  const diagnostics = [];
  if (!look.id) diagnostics.push(diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.LOOK_ID_MISSING, '造型缺少 id', { passportId: passport.id }));
  if (look.id && passport.looks.some((item) => item.id === look.id)) {
    diagnostics.push(diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.LOOK_DUPLICATE_ID, `造型 id 已存在：${look.id}`, { passportId: passport.id, lookId: look.id }));
  }
  const imageIds = new Set(passport.images.map((image) => image.id));
  for (const imageId of look.imageIds) {
    if (!imageIds.has(imageId)) {
      diagnostics.push(diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.LOOK_IMAGE_UNKNOWN, `造型「${look.name}」引用了护照外图片：${imageId}`, { passportId: passport.id, lookId: look.id || null, imageId }));
    }
  }
  if (diagnostics.length > 0) return deepFreeze({ ok: false, passport: deepFreeze(passport), look: null, diagnostics });
  passport.looks = [...passport.looks, look];
  return deepFreeze({ ok: true, passport, look: deepClone(look), diagnostics: [] });
}

export function updateLook(passportInput, lookId, patch = {}) {
  const base = asPassport(passportInput);
  if (!base.ok) return deepFreeze({ ok: false, passport: deepFreeze(base.passport), look: null, diagnostics: base.diagnostics });
  const passport = base.passport;
  const targetId = cleanString(lookId);
  const index = passport.looks.findIndex((look) => look.id === targetId);
  if (index < 0) {
    return deepFreeze({
      ok: false,
      passport,
      look: null,
      diagnostics: [diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.LOOK_NOT_FOUND, `造型不存在：${targetId}`, { passportId: passport.id, lookId: targetId })],
    });
  }
  const merged = normalizeLook({ ...passport.looks[index], ...(isPlainObject(patch) ? deepClone(patch) : {}), id: targetId }, passport.id, index);
  const imageIds = new Set(passport.images.map((image) => image.id));
  const unknown = merged.imageIds.filter((imageId) => !imageIds.has(imageId));
  if (unknown.length > 0) {
    return deepFreeze({
      ok: false,
      passport,
      look: null,
      diagnostics: unknown.map((imageId) => diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.LOOK_IMAGE_UNKNOWN, `造型「${merged.name}」引用了护照外图片：${imageId}`, { passportId: passport.id, lookId: targetId, imageId })),
    });
  }
  passport.looks = passport.looks.map((look, i) => (i === index ? merged : look));
  return deepFreeze({ ok: true, passport, look: deepClone(merged), diagnostics: [] });
}

export function getLook(passportInput, lookId) {
  const { passport } = asPassport(passportInput);
  const look = passport.looks.find((item) => item.id === cleanString(lookId)) ?? null;
  return look ? deepFreeze(deepClone(look)) : null;
}

/**
 * 导入即复制隔离：把资产库护照深拷贝进项目。
 * 副本换新 id（默认 `${源id}__copy`，与项目已有 id 冲突时自动加序号），
 * 图片与造型 id 同步加副本后缀，避免与库内实体混淆；溯源记在
 * sourcePassportId / sourceVersion。此后修改资产库原件（含嵌套字段）
 * 不会影响项目副本，反之亦然。
 */
export function importPassportToProject(libraryPassport, project = {}, options = {}) {
  const base = asPassport(libraryPassport);
  if (!base.ok) {
    return deepFreeze({ ok: false, project: deepFreeze(deepClone(isPlainObject(project) ? project : {})), asset: null, diagnostics: base.diagnostics });
  }
  const source = base.passport;
  const nextProject = isPlainObject(project) ? deepClone(project) : {};
  const existingAssets = Array.isArray(nextProject.assets) ? nextProject.assets : [];
  const existingIds = new Set(existingAssets.map((asset) => cleanString(asset?.id ?? '')));

  let copyId = cleanString(options.newId ?? '') || `${source.id}__copy`;
  if (existingIds.has(copyId)) {
    if (options.newId) {
      return deepFreeze({
        ok: false,
        project: nextProject,
        asset: null,
        diagnostics: [diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.IMPORT_ID_CONFLICT, `项目内已存在资产 id：${copyId}`, { passportId: source.id, imageId: null })],
      });
    }
    let n = 2;
    while (existingIds.has(`${copyId}_${n}`)) n += 1;
    copyId = `${copyId}_${n}`;
  }
  const suffix = copyId.slice(source.id.length) || '__copy';
  const remap = (id) => `${id}${suffix}`;

  const copy = deepClone(source);
  copy.id = copyId;
  copy.images = copy.images.map((image) => ({ ...image, id: remap(image.id) }));
  copy.looks = copy.looks.map((look) => ({
    ...look,
    id: remap(look.id),
    passportId: copyId,
    imageIds: look.imageIds.map(remap),
  }));
  copy.sourcePassportId = source.id;
  copy.sourceVersion = source.version;
  copy.importedAt = options.importedAt ?? null;
  copy.projectId = cleanString(options.projectId ?? nextProject.id ?? '') || null;

  nextProject.assets = [...existingAssets, copy];
  return deepFreeze({ ok: true, project: nextProject, asset: deepClone(copy), diagnostics: [] });
}

function collectShotImageRefs(shot) {
  const refs = [];
  const push = (imageId, via, extra = {}) => {
    const id = cleanString(imageId);
    if (id) refs.push({ imageId: id, via, ...extra });
  };
  for (const key of ['imageRefs', 'referenceImageIds', 'imageIds']) {
    if (Array.isArray(shot[key])) for (const item of shot[key]) push(isPlainObject(item) ? item.id ?? item.imageId : item, key);
  }
  for (const key of ['assetRefs', 'references', 'refs']) {
    if (!Array.isArray(shot[key])) continue;
    for (const ref of shot[key]) {
      if (!isPlainObject(ref)) continue;
      push(ref.imageId ?? ref.refImageId, key, { assetId: cleanString(ref.assetId ?? ref.passportId ?? '') || null, lookId: cleanString(ref.lookId ?? '') || null });
      if (Array.isArray(ref.imageIds)) for (const imageId of ref.imageIds) push(imageId, key, { assetId: cleanString(ref.assetId ?? ref.passportId ?? '') || null });
    }
  }
  if (isPlainObject(shot.data)) refs.push(...collectShotImageRefs(shot.data));
  return refs;
}

/**
 * 找出引用某张图片的全部镜头。shots 可为数组，或含 shots/nodes 的项目对象。
 */
export function findImageReferences(shotsOrProject, imageId) {
  const targetId = cleanString(imageId);
  const shots = Array.isArray(shotsOrProject)
    ? shotsOrProject
    : [...(Array.isArray(shotsOrProject?.shots) ? shotsOrProject.shots : []),
       ...(Array.isArray(shotsOrProject?.nodes) ? shotsOrProject.nodes : [])];
  const referencingShots = [];
  for (const shot of shots) {
    if (!isPlainObject(shot)) continue;
    const hits = collectShotImageRefs(shot).filter((ref) => ref.imageId === targetId);
    if (hits.length > 0) {
      referencingShots.push({
        shotId: cleanString(shot.id ?? shot.shotId ?? '') || null,
        shotName: cleanString(shot.name ?? shot.title ?? '') || null,
        via: [...new Set(hits.map((hit) => hit.via))],
      });
    }
  }
  return deepFreeze(referencingShots);
}

/**
 * 删除护照图片：仍被镜头引用时拦截并列出引用镜头，护照原样返回；
 * 无引用时删除图片，并从各造型 imageIds 中摘除。
 * 签名：deletePassportImage(passport, imageId, shots)
 *   或 deletePassportImage({ passport, imageId, shots })。
 */
export function deletePassportImage(passportOrInput, imageIdArg, shotsArg = []) {
  const input = isPlainObject(passportOrInput) && ('imageId' in passportOrInput || 'passport' in passportOrInput)
    ? passportOrInput
    : { passport: passportOrInput, imageId: imageIdArg, shots: shotsArg };
  const base = asPassport(input.passport ?? {});
  const imageId = cleanString(input.imageId ?? '');
  const passport = base.passport;

  if (!passport.images.some((image) => image.id === imageId)) {
    return deepFreeze({
      ok: false,
      blocked: false,
      passport,
      referencingShots: [],
      diagnostics: [diagnostic(ASSET_PASSPORT_DIAGNOSTIC_CODES.IMAGE_NOT_FOUND, `图片不存在：${imageId}`, { passportId: passport.id || null, imageId })],
    });
  }

  const referencingShots = findImageReferences(input.shots ?? input.project ?? [], imageId);
  if (referencingShots.length > 0) {
    const list = referencingShots.map((shot) => shot.shotName ? `${shot.shotName}(${shot.shotId})` : shot.shotId).join('、');
    return deepFreeze({
      ok: false,
      blocked: true,
      passport,
      referencingShots: deepClone(referencingShots),
      diagnostics: [diagnostic(
        ASSET_PASSPORT_DIAGNOSTIC_CODES.IMAGE_REFERENCED,
        `图片 ${imageId} 仍被 ${referencingShots.length} 个镜头引用，禁止删除：${list}`,
        { passportId: passport.id, imageId, referencingShotIds: referencingShots.map((shot) => shot.shotId) },
      )],
    });
  }

  passport.images = passport.images.filter((image) => image.id !== imageId);
  passport.looks = passport.looks.map((look) => ({ ...look, imageIds: look.imageIds.filter((id) => id !== imageId) }));
  return deepFreeze({ ok: true, blocked: false, passport, referencingShots: [], diagnostics: [] });
}
