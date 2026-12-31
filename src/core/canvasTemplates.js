/**
 * Canvas templates: save a canvas skeleton once, instantiate it per
 * episode with a fresh cast / style pack / voice bindings.
 *
 * A template keeps structure only — node types, positions, edges,
 * segment/shot scaffolding, blocking tables, script/storyboard modes.
 * Volatile production state (outputs, approvals, review decisions,
 * job ids, stale flags, generated media bindings) is stripped at save
 * time so an instance never inherits another episode's takes or a
 * pre-approved review gate. Cast slots are derived from character
 * nodes; instantiation remaps every node id, applies the cast/voice
 * bindings slot by slot, and validates version + slot coverage before
 * anything is handed back.
 */

export const TEMPLATE_SCHEMA = 'reelnode-canvas-template/v1';
export const TEMPLATE_SCHEMA_VERSION = 1;

const VOLATILE_KEYS = new Set([
  'output', 'outputs', 'outputPath', 'mediaUrl', 'resultUrl', 'takeUrl',
  'approval', 'approved', 'approvedBy', 'approvedAt', 'review', 'reviewDecision',
  'jobId', 'receiptId', 'externalTaskId', 'externalHandle', 'externalTaskUrl',
  'stale', 'staleReason', 'staleReasons', 'staleAt', 'staleBy', 'staleVia',
  'style_changed', 'needsRegeneration', 'status', 'inFlight', 'lock',
  'createdAt', 'updatedAt', 'dataUri',
]);

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function stripVolatile(value) {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (VOLATILE_KEYS.has(key)) continue;
    out[key] = stripVolatile(v);
  }
  return out;
}

function slug(raw, fallback) {
  const s = clean(String(raw ?? '')).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return s || fallback;
}

function nodeKind(node) {
  return clean(node && (node.type || node.kind || (node.data && node.data.kind))) || 'node';
}

function isCharacterNode(node) {
  const kind = nodeKind(node).toLowerCase();
  const data = (node && node.data) || {};
  return kind.includes('character') || kind === 'cast' || Boolean(data.characterId && (data.lock || data.voiceDescription || data.voice));
}

/**
 * Build a template from a canvas/project snapshot.
 * Input: { id, name, version?, nodes, edges, stylePackId, scriptMode,
 *          storyboardMode, aspectRatio, castSlots? }
 * castSlots may be given explicitly; otherwise one slot is derived per
 * character node (slotId = characterId or node id).
 */
export function createCanvasTemplate(input = {}) {
  const nodesIn = Array.isArray(input.nodes) ? input.nodes : [];
  const edgesIn = Array.isArray(input.edges) ? input.edges : [];
  const errors = [];
  if (nodesIn.length === 0) {
    errors.push({ code: 'TEMPLATE_NODES_EMPTY', message: '模板需要至少一个画布节点' });
  }
  const seen = new Set();
  const nodes = [];
  for (const raw of nodesIn) {
    const id = clean(raw && raw.id);
    if (!id) { errors.push({ code: 'TEMPLATE_NODE_ID_MISSING', message: '模板节点缺 id' }); continue; }
    if (seen.has(id)) { errors.push({ code: 'TEMPLATE_NODE_ID_DUPLICATE', message: `模板节点 id 重复：${id}` }); continue; }
    seen.add(id);
    nodes.push({
      id,
      type: nodeKind(raw),
      position: raw.position && typeof raw.position === 'object'
        ? { x: Number(raw.position.x) || 0, y: Number(raw.position.y) || 0 }
        : { x: 0, y: 0 },
      data: stripVolatile(clone(raw.data || {})),
    });
  }
  const edges = [];
  for (const raw of edgesIn) {
    const source = clean(raw && (raw.source || raw.from));
    const target = clean(raw && (raw.target || raw.to));
    if (!source || !target) continue;
    if (!seen.has(source) || !seen.has(target)) {
      errors.push({ code: 'TEMPLATE_EDGE_DANGLING', message: `模板连线指向不存在的节点：${source} -> ${target}` });
      continue;
    }
    edges.push({
      id: clean(raw.id) || `e-${source}-${target}`,
      source,
      target,
      ...(raw.label ? { label: clean(raw.label) } : {}),
      ...(raw.data ? { data: stripVolatile(clone(raw.data)) } : {}),
    });
  }

  let castSlots;
  if (Array.isArray(input.castSlots) && input.castSlots.length > 0) {
    castSlots = input.castSlots.map((slot, i) => ({
      slotId: slug(slot.slotId || slot.characterId || slot.id, `cast_${i + 1}`),
      role: clean(slot.role || slot.name) || `角色槽位${i + 1}`,
      nodeId: clean(slot.nodeId) || null,
      required: slot.required !== false,
    }));
  } else {
    castSlots = nodes.filter(isCharacterNode).map((node, i) => ({
      slotId: slug(node.data.characterId || node.id, `cast_${i + 1}`),
      role: clean(node.data.name || node.data.title) || `角色槽位${i + 1}`,
      nodeId: node.id,
      required: true,
    }));
  }
  const slotSeen = new Set();
  for (const slot of castSlots) {
    if (slotSeen.has(slot.slotId)) {
      errors.push({ code: 'TEMPLATE_CAST_SLOT_DUPLICATE', message: `cast 槽位重复：${slot.slotId}` });
    }
    slotSeen.add(slot.slotId);
    if (slot.nodeId && !seen.has(slot.nodeId)) {
      errors.push({ code: 'TEMPLATE_CAST_SLOT_NODE_MISSING', message: `cast 槽位 ${slot.slotId} 绑定的节点不存在：${slot.nodeId}` });
    }
  }

  const template = {
    schema: TEMPLATE_SCHEMA,
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    id: slug(input.id || input.name, 'canvas-template'),
    name: clean(input.name) || '未命名模板',
    version: Math.max(1, Math.floor(Number(input.version) || 1)),
    aspectRatio: clean(input.aspectRatio) || '9:16',
    scriptMode: clean(input.scriptMode) === 'long' ? 'long' : 'field',
    storyboardMode: ['sheet', 'sketch'].includes(clean(input.storyboardMode)) ? clean(input.storyboardMode) : 'off',
    stylePackId: clean(input.stylePackId) || null,
    castSlots,
    nodes,
    edges,
  };
  return { ok: errors.length === 0, template, errors };
}

export function validateCanvasTemplate(template) {
  const errors = [];
  if (!template || typeof template !== 'object') {
    return { ok: false, errors: [{ code: 'TEMPLATE_INVALID', message: '模板不是对象' }] };
  }
  if (template.schema !== TEMPLATE_SCHEMA || Number(template.schemaVersion) !== TEMPLATE_SCHEMA_VERSION) {
    errors.push({
      code: 'TEMPLATE_VERSION_UNSUPPORTED',
      message: `模板 schema 不支持：${template.schema || '?'} v${template.schemaVersion ?? '?'}（当前 ${TEMPLATE_SCHEMA} v${TEMPLATE_SCHEMA_VERSION}）`,
    });
  }
  const rebuilt = createCanvasTemplate(template);
  errors.push(...rebuilt.errors);
  return { ok: errors.length === 0, errors };
}

/**
 * Instantiate a template for a new episode.
 * bindings: { episodeId, title, stylePackId?, scriptMode?, storyboardMode?,
 *   cast: { [slotId]: { characterId, name, lock?, voiceDescription?,
 *     voiceDescriptionLabel?, waveformAnchor?, voiceId?/ttsVoiceId?,
 *     referenceAudioUrl?/voice_audio_url? } } }
 * Unknown cast slots and missing required slots are hard errors —
 * a half-cast episode must not silently dispatch.
 */
export function instantiateCanvasTemplate(template, bindings = {}) {
  const check = validateCanvasTemplate(template);
  if (!check.ok) return { ok: false, errors: check.errors };
  const episodeId = slug(bindings.episodeId || bindings.id || bindings.title, '');
  if (!episodeId) {
    return { ok: false, errors: [{ code: 'TEMPLATE_EPISODE_ID_REQUIRED', message: '实例化需要 episodeId（新集标识）' }] };
  }
  const castIn = bindings.cast && typeof bindings.cast === 'object' ? bindings.cast : {};
  const slotIds = new Set(template.castSlots.map((s) => s.slotId));
  const errors = [];
  for (const key of Object.keys(castIn)) {
    if (!slotIds.has(key)) {
      errors.push({ code: 'TEMPLATE_CAST_SLOT_UNKNOWN', message: `cast 绑定了模板没有的槽位：${key}` });
    }
  }
  const cast = {};
  for (const slot of template.castSlots) {
    const bound = castIn[slot.slotId];
    if (!bound || typeof bound !== 'object' || !clean(bound.name || bound.characterId)) {
      if (slot.required) {
        errors.push({ code: 'TEMPLATE_CAST_SLOT_UNBOUND', message: `必填 cast 槽位未绑定：${slot.slotId}（${slot.role}）` });
      }
      continue;
    }
    const voiceId = clean(bound.voiceId || bound.ttsVoiceId);
    const referenceAudioUrl = clean(bound.referenceAudioUrl || bound.voice_audio_url || bound.voiceAudioUrl);
    cast[slot.slotId] = {
      slotId: slot.slotId,
      role: slot.role,
      characterId: slug(bound.characterId || bound.name, slot.slotId),
      name: clean(bound.name) || clean(bound.characterId),
      ...(bound.lock ? { lock: clean(bound.lock) } : {}),
      ...(bound.voiceDescription ? { voiceDescription: clean(bound.voiceDescription) } : {}),
      ...(bound.voiceDescriptionLabel ? { voiceDescriptionLabel: clean(bound.voiceDescriptionLabel) } : {}),
      ...(bound.waveformAnchor ? { waveformAnchor: clean(bound.waveformAnchor) } : {}),
      voiceId,
      ttsVoiceId: voiceId,
      referenceAudioUrl,
      voice_audio_url: referenceAudioUrl,
      voiceLocked: Boolean(voiceId || referenceAudioUrl),
    };
  }
  if (errors.length > 0) return { ok: false, errors };

  const idMap = new Map(template.nodes.map((n) => [n.id, `${episodeId}__${n.id}`]));
  const slotByNode = new Map(template.castSlots.filter((s) => s.nodeId).map((s) => [s.nodeId, s.slotId]));
  const nodes = template.nodes.map((node) => {
    const data = clone(node.data || {});
    const slotId = slotByNode.get(node.id);
    if (slotId && cast[slotId]) {
      const c = cast[slotId];
      data.characterId = c.characterId;
      data.name = c.name;
      if (c.lock) data.lock = c.lock;
      if (c.voiceDescription) data.voiceDescription = c.voiceDescription;
      if (c.voiceDescriptionLabel) data.voiceDescriptionLabel = c.voiceDescriptionLabel;
      if (c.waveformAnchor) data.waveformAnchor = c.waveformAnchor;
      data.voiceId = c.voiceId;
      data.ttsVoiceId = c.ttsVoiceId;
      data.voice_audio_url = c.voice_audio_url;
      data.castSlotId = slotId;
    }
    return { id: idMap.get(node.id), type: node.type, position: { ...node.position }, data };
  });
  const edges = template.edges.map((edge) => ({
    ...clone(edge),
    id: `${episodeId}__${edge.id}`,
    source: idMap.get(edge.source),
    target: idMap.get(edge.target),
  }));

  const warnings = Object.values(cast)
    .filter((c) => !c.voiceLocked)
    .map((c) => ({
      code: 'TEMPLATE_VOICE_UNLOCKED',
      message: `${c.name} 无参考音频且无 TTS voiceId，声线未锁定（双缺仅 warning）`,
      slotId: c.slotId,
    }));

  return {
    ok: true,
    episode: {
      episodeId,
      title: clean(bindings.title) || episodeId,
      templateRef: { templateId: template.id, templateVersion: template.version, schemaVersion: template.schemaVersion },
      aspectRatio: template.aspectRatio,
      scriptMode: clean(bindings.scriptMode) === 'long' ? 'long'
        : clean(bindings.scriptMode) === 'field' ? 'field' : template.scriptMode,
      storyboardMode: ['off', 'sheet', 'sketch'].includes(clean(bindings.storyboardMode))
        ? clean(bindings.storyboardMode) : template.storyboardMode,
      stylePackId: clean(bindings.stylePackId) || template.stylePackId,
      cast,
      nodes,
      edges,
    },
    warnings,
  };
}
