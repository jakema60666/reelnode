/**
 * ReelNode - designCards.js
 * 高频 direction 设计卡（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 8 类：表演 / 站位 / 连续性 / 镜头 / 光影 / 服装 / 道具 / 情绪。
 * 每类有固定字段表与编译去向（prompt 段落）；字段带状态
 * （missing/draft/confirmed/locked/stale）。编译时记录去向与 basisHash；
 * 改一卡 -> 关联镜头的已编译 basis 标记过期（staleShotIds），
 * 重新编译记录后恢复 fresh。锁定字段不可直接改写。
 */

export const DESIGN_CARD_SCHEMA_VERSION = '1.0.0';

export const DESIGN_CARD_TYPES = Object.freeze([
  'performance',
  'blocking',
  'continuity',
  'camera',
  'lighting',
  'wardrobe',
  'prop',
  'emotion',
]);

export const DESIGN_FIELD_STATUSES = Object.freeze([
  'missing',
  'draft',
  'confirmed',
  'locked',
  'stale',
]);

const TYPE_SET = new Set(DESIGN_CARD_TYPES);
const FIELD_STATUS_SET = new Set(DESIGN_FIELD_STATUSES);

function field(key, label, required = false) {
  return Object.freeze({ key, label, required });
}

/** 8 类 direction 卡的字段表与编译去向。compileTarget 为 prompt 段落名。 */
export const DESIGN_CARD_SPECS = Object.freeze({
  performance: Object.freeze({
    type: 'performance', label: '表演', compileTarget: 'performance',
    fields: Object.freeze([
      field('action', '动作', true), field('expression', '表情'),
      field('gesture', '手势'), field('eyeline', '视线'),
    ]),
  }),
  blocking: Object.freeze({
    type: 'blocking', label: '站位', compileTarget: 'blocking',
    fields: Object.freeze([
      field('positions', '站位', true), field('facing', '朝向'),
      field('distance', '间距'), field('movementPath', '走位路径'),
    ]),
  }),
  continuity: Object.freeze({
    type: 'continuity', label: '连续性', compileTarget: 'continuity',
    fields: Object.freeze([
      field('carryOver', '承接状态', true), field('stateChanges', '状态变化'),
      field('exitState', '出画状态'),
    ]),
  }),
  camera: Object.freeze({
    type: 'camera', label: '镜头', compileTarget: 'camera',
    fields: Object.freeze([
      field('shotSize', '景别', true), field('movement', '运镜'),
      field('angle', '机位角度'), field('lens', '焦段'),
    ]),
  }),
  lighting: Object.freeze({
    type: 'lighting', label: '光影', compileTarget: 'lighting',
    fields: Object.freeze([
      field('keyLight', '主光', true), field('colorTemperature', '色温'),
      field('contrast', '反差'), field('practicalSources', '实景光源'),
    ]),
  }),
  wardrobe: Object.freeze({
    type: 'wardrobe', label: '服装', compileTarget: 'wardrobe',
    fields: Object.freeze([
      field('outfit', '服装', true), field('accessories', '配饰'),
      field('hairMakeup', '妆发'), field('condition', '服装状态'),
    ]),
  }),
  prop: Object.freeze({
    type: 'prop', label: '道具', compileTarget: 'prop',
    fields: Object.freeze([
      field('items', '道具清单', true), field('placement', '摆放'),
      field('interaction', '互动方式'), field('state', '道具状态'),
    ]),
  }),
  emotion: Object.freeze({
    type: 'emotion', label: '情绪', compileTarget: 'emotion',
    fields: Object.freeze([
      field('arc', '情绪弧线', true), field('intensity', '强度'),
      field('trigger', '触发点'), field('release', '释放点'),
    ]),
  }),
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(deepClone);
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function stableStringify(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v) ?? 'null').join(',')}]`;
  const pairs = [];
  for (const key of Object.keys(value).sort()) {
    const s = stableStringify(value[key]);
    if (s !== undefined) pairs.push(`${JSON.stringify(key)}:${s}`);
  }
  return `{${pairs.join(',')}}`;
}

function hashOf(value) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(stableStringify(value) ?? '')) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

function normalizeType(type) {
  const t = cleanString(type).toLowerCase();
  if (!TYPE_SET.has(t)) {
    throw new TypeError(`design card type must be one of ${DESIGN_CARD_TYPES.join('/')}, got: ${type ?? '(empty)'}`);
  }
  return t;
}

function normalizeShotIds(raw) {
  const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  return [...new Set(list.map(cleanString).filter(Boolean))];
}

function normalizeFieldValue(raw) {
  if (isPlainObject(raw) && ('value' in raw || 'status' in raw)) {
    const status = cleanString(raw.status).toLowerCase();
    return {
      value: raw.value === undefined ? null : deepClone(raw.value),
      status: FIELD_STATUS_SET.has(status) ? status : (raw.value == null || raw.value === '' ? 'missing' : 'draft'),
      ...(raw.source !== undefined ? { source: raw.source } : {}),
    };
  }
  if (raw === undefined || raw === null || raw === '') return { value: null, status: 'missing' };
  return { value: deepClone(raw), status: 'draft' };
}

function buildFields(type, rawFields) {
  const spec = DESIGN_CARD_SPECS[type];
  const fields = {};
  for (const def of spec.fields) {
    fields[def.key] = { label: def.label, required: def.required, ...normalizeFieldValue(rawFields?.[def.key]) };
  }
  // 规格外自定义字段保留，不丢数据。
  if (isPlainObject(rawFields)) {
    for (const key of Object.keys(rawFields)) {
      if (!(key in fields)) {
        fields[key] = { label: key, required: false, ...normalizeFieldValue(rawFields[key]) };
      }
    }
  }
  return fields;
}

function cardStatus(fields) {
  const values = Object.values(fields);
  if (values.some((f) => f.required && (f.status === 'missing' || f.value == null || f.value === ''))) {
    return 'incomplete';
  }
  if (values.some((f) => f.status === 'stale')) return 'stale';
  if (values.every((f) => f.status === 'locked' || f.status === 'missing')) return 'locked';
  if (values.some((f) => f.status === 'draft')) return 'draft';
  return 'ready';
}

/** 语义 basis：只含类型/标题/关联镜/字段值，状态与编译记录不参与。 */
export function designCardBasisHash(card) {
  const fieldValues = {};
  for (const [key, f] of Object.entries(card?.fields ?? {})) fieldValues[key] = f?.value ?? null;
  return hashOf({
    type: card?.type, title: card?.title, shotIds: card?.shotIds ?? [], fieldValues,
  });
}

function staleShotIdsOf(card) {
  const current = designCardBasisHash(card);
  return Object.entries(card.compiledBasisByShot ?? {})
    .filter(([, record]) => record?.basisHash !== current)
    .map(([shotId]) => shotId)
    .sort();
}

function finalizeCard(card) {
  const basisHash = designCardBasisHash(card);
  const staleShotIds = staleShotIdsOf(card);
  return deepFreeze({
    ...card,
    basisHash,
    staleShotIds,
    basisStatus: staleShotIds.length > 0 ? 'stale' : 'fresh',
    status: cardStatus(card.fields),
  });
}

/** 创建一张 direction 设计卡。无 id 时按内容生成确定性 id。 */
export function createDesignCard(input = {}) {
  if (!isPlainObject(input)) throw new TypeError('createDesignCard input must be an object');
  const type = normalizeType(input.type ?? input.kind);
  const spec = DESIGN_CARD_SPECS[type];
  const fields = buildFields(type, input.fields ?? input.values ?? {});
  const shotIds = normalizeShotIds(input.shotIds ?? input.shotId);
  const title = cleanString(input.title ?? input.name) || `${spec.label}设计`;
  const draft = {
    schemaVersion: DESIGN_CARD_SCHEMA_VERSION,
    id: cleanString(input.id) || `design_${type}_${hashOf({ type, title, shotIds, fields }).slice(0, 12)}`,
    type,
    label: spec.label,
    title,
    shotIds,
    fields,
    compileTarget: spec.compileTarget,
    compileDestinations: Array.isArray(input.compileDestinations) ? deepClone(input.compileDestinations) : [],
    compiledBasisByShot: isPlainObject(input.compiledBasisByShot) ? deepClone(input.compiledBasisByShot) : {},
    version: Number.isFinite(input.version) ? input.version : 1,
  };
  return finalizeCard(draft);
}

export function validateDesignCard(card) {
  const errors = [];
  if (!isPlainObject(card)) {
    return deepFreeze({ ok: false, errors: [{ code: 'CARD_NOT_OBJECT', path: '$', message: '设计卡必须是对象' }] });
  }
  if (!TYPE_SET.has(cleanString(card.type))) {
    errors.push({ code: 'TYPE_INVALID', path: '$.type', message: `type 必须是 ${DESIGN_CARD_TYPES.join('/')}` });
  }
  if (!cleanString(card.id)) errors.push({ code: 'ID_MISSING', path: '$.id', message: '设计卡缺少 id' });
  if (TYPE_SET.has(cleanString(card.type))) {
    for (const def of DESIGN_CARD_SPECS[card.type].fields) {
      const f = card.fields?.[def.key];
      if (!f) {
        errors.push({ code: 'FIELD_MISSING', path: `$.fields.${def.key}`, message: `缺少字段 ${def.key}（${def.label}）` });
      } else if (!FIELD_STATUS_SET.has(cleanString(f.status))) {
        errors.push({ code: 'FIELD_STATUS_INVALID', path: `$.fields.${def.key}.status`, message: `字段 ${def.key} 状态不合法：${f.status ?? '(空)'}` });
      } else if (def.required && (f.value == null || f.value === '')) {
        errors.push({ code: 'REQUIRED_FIELD_EMPTY', path: `$.fields.${def.key}`, message: `必填字段 ${def.key}（${def.label}）为空` });
      }
    }
  }
  return deepFreeze({ ok: errors.length === 0, errors });
}

function fieldText(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(fieldText).filter(Boolean).join('、');
  if (isPlainObject(value)) return Object.values(value).map(fieldText).filter(Boolean).join('、');
  return cleanString(value);
}

/**
 * 编译一组设计卡：按 compileTarget 分段输出文本行，
 * 并为每张卡生成编译去向记录（cardId/字段/target/关联镜/basisHash）。
 */
export function compileDesignCards(cards = [], options = {}) {
  if (!Array.isArray(cards)) throw new TypeError('compileDesignCards cards must be an array');
  const shotId = cleanString(options.shotId) || null;
  const sections = {};
  const destinations = [];
  for (const rawCard of cards) {
    const card = createDesignCard(rawCard);
    if (shotId && card.shotIds.length > 0 && !card.shotIds.includes(shotId)) continue;
    const lines = [];
    for (const [key, f] of Object.entries(card.fields)) {
      const text = fieldText(f.value);
      if (!text) continue;
      lines.push(`${f.label}：${text}`);
      destinations.push({
        cardId: card.id,
        cardType: card.type,
        field: key,
        target: card.compileTarget,
        shotIds: shotId ? [shotId] : [...card.shotIds],
        basisHash: card.basisHash,
      });
    }
    if (lines.length > 0) {
      sections[card.compileTarget] = [...(sections[card.compileTarget] ?? []), ...lines];
    }
  }
  const text = Object.entries(sections)
    .map(([target, lines]) => `【${target}】\n${lines.join('；')}`)
    .join('\n');
  return deepFreeze({
    schemaVersion: DESIGN_CARD_SCHEMA_VERSION,
    shotId,
    sections,
    text,
    destinations,
    basisHash: hashOf(destinations.map((d) => [d.cardId, d.field, d.basisHash])),
  });
}

/**
 * 记录编译去向：把 destinations 写回卡片并冻结各关联镜的 compiled basis。
 * 返回新卡数组（原卡不变）；记录后 basisStatus=fresh。
 */
export function recordCompileDestinations(cards = [], compileResult = {}, options = {}) {
  if (!Array.isArray(cards)) throw new TypeError('recordCompileDestinations cards must be an array');
  const destinations = Array.isArray(compileResult.destinations) ? compileResult.destinations : [];
  return deepFreeze(cards.map((rawCard) => {
    const card = createDesignCard(rawCard);
    const mine = destinations.filter((d) => d.cardId === card.id);
    if (mine.length === 0) return card;
    const compiledBasisByShot = { ...card.compiledBasisByShot };
    const shotIds = new Set(mine.flatMap((d) => d.shotIds ?? []));
    if (shotIds.size === 0 && card.shotIds.length > 0) card.shotIds.forEach((s) => shotIds.add(s));
    for (const shotId of shotIds) {
      compiledBasisByShot[shotId] = {
        basisHash: card.basisHash,
        target: card.compileTarget,
        compiledAt: options.now ?? null,
      };
    }
    return finalizeCard({
      ...card,
      compileDestinations: [...card.compileDestinations, ...deepClone(mine)],
      compiledBasisByShot,
    });
  }));
}

export const markDesignCardsCompiled = recordCompileDestinations;

/**
 * 修改一张卡。语义变化时关联镜的已编译 basis 过期：
 * 返回 { ok, card, changed, staleShotIds, invalidatedBasis }。
 * 锁定字段被改写时 ok:false 且原卡不变。
 */
export function updateDesignCard(card, patch = {}) {
  if (!isPlainObject(card)) throw new TypeError('updateDesignCard card must be an object');
  if (!isPlainObject(patch)) throw new TypeError('updateDesignCard patch must be an object');
  const current = createDesignCard(card);
  const errors = [];
  const nextFields = deepClone(current.fields);
  const patchFields = isPlainObject(patch.fields) ? patch.fields : {};
  for (const [key, raw] of Object.entries(patchFields)) {
    const existing = nextFields[key];
    const normalized = normalizeFieldValue(raw);
    const valueChanged = stableStringify(existing?.value ?? null) !== stableStringify(normalized.value);
    if (existing?.status === 'locked' && valueChanged && patch.unlock !== true) {
      errors.push({
        code: 'FIELD_LOCKED', path: `$.fields.${key}`,
        message: `字段 ${key}（${existing.label}）已锁定，不可直接改写`,
      });
      continue;
    }
    nextFields[key] = {
      label: existing?.label ?? key,
      required: existing?.required ?? false,
      ...normalized,
      status: valueChanged && normalized.status === 'draft' ? 'draft' : normalized.status,
    };
  }
  if (errors.length > 0) {
    return deepFreeze({
      ok: false, errors, card: current, changed: false,
      staleShotIds: [...current.staleShotIds], invalidatedBasis: [],
    });
  }
  const next = finalizeCard({
    ...current,
    title: patch.title !== undefined ? cleanString(patch.title) || current.title : current.title,
    shotIds: patch.shotIds !== undefined || patch.shotId !== undefined
      ? normalizeShotIds(patch.shotIds ?? patch.shotId) : current.shotIds,
    fields: nextFields,
    version: current.version + 1,
  });
  const changed = next.basisHash !== current.basisHash;
  const staleShotIds = changed ? [...next.staleShotIds] : [];
  return deepFreeze({
    ok: true,
    errors: [],
    card: changed ? next : finalizeCard({ ...next, version: current.version }),
    changed,
    staleShotIds,
    invalidatedBasis: staleShotIds.map((shotId) => ({
      shotId,
      cardId: current.id,
      status: 'stale',
      previousBasisHash: current.compiledBasisByShot[shotId]?.basisHash ?? null,
      currentBasisHash: next.basisHash,
    })),
  });
}

export function setDesignFieldStatus(card, fieldKey, status) {
  const s = cleanString(status).toLowerCase();
  if (!FIELD_STATUS_SET.has(s)) {
    throw new TypeError(`field status must be one of ${DESIGN_FIELD_STATUSES.join('/')}, got: ${status ?? '(empty)'}`);
  }
  const current = createDesignCard(card);
  if (!(fieldKey in current.fields)) throw new TypeError(`unknown design field: ${fieldKey}`);
  const fields = deepClone(current.fields);
  fields[fieldKey] = { ...fields[fieldKey], status: s };
  return finalizeCard({ ...current, fields });
}

/** 汇总一组卡中 basis 已过期的镜头。 */
export function getStaleShots(cards = []) {
  if (!Array.isArray(cards)) throw new TypeError('getStaleShots cards must be an array');
  const stale = [];
  for (const rawCard of cards) {
    const card = createDesignCard(rawCard);
    for (const shotId of card.staleShotIds) {
      stale.push({ shotId, cardId: card.id, cardType: card.type, status: 'stale' });
    }
  }
  return deepFreeze(stale.sort((a, b) => a.shotId.localeCompare(b.shotId) || a.cardId.localeCompare(b.cardId)));
}
