/**
 * Pure ESM helpers for ReelNode Yingce-parity features (subscription-first, zero external API calls):
 * 1. Character voice sample & dubbing instruction binding
 * 2. Cross-project Asset Library (角色库 / 场景库 / 风格板)
 * 3. One-click AI action menu planners (角色卡提取 / 分镜规划 / 分镜修复 / 场景卡提取)
 * 4. Canvas marquee box selection & JSON import/export schema validation
 * 5. Unified 4-modality generation task queue state machine (text / image / video / audio)
 */

// ---------------------------------------------------------------------------
// 1. Voice Sample & Dubbing Instruction
// ---------------------------------------------------------------------------

export function normalizeVoiceFields(data = {}) {
  const voiceSampleUrl = String(data?.voiceSampleUrl || '').trim();
  const voiceSampleLabel = String(data?.voiceSampleLabel || '').trim();
  const dubbingInstruction = String(data?.dubbingInstruction || '').trim();
  return { voiceSampleUrl, voiceSampleLabel, dubbingInstruction };
}

export function hasVoiceSample(nodeOrData) {
  const d = nodeOrData && nodeOrData.data ? nodeOrData.data : (nodeOrData || {});
  return Boolean(String(d?.voiceSampleUrl || '').trim());
}

export function summarizeBoundVoices(orderedRefs = []) {
  const chars = (orderedRefs || []).filter((r) => r && r.type === 'character_card');
  const withAudio = chars.filter((r) => Boolean(String(r.voiceSampleUrl || '').trim()));
  const withDubbing = chars.filter((r) => Boolean(String(r.dubbingInstruction || '').trim()));
  return {
    totalCharacters: chars.length,
    withAudioCount: withAudio.length,
    withDubbingCount: withDubbing.length,
    items: chars.map((r) => ({
      nodeId: r.nodeId || r.id,
      title: r.title || r.slot || r.nodeId,
      slot: r.slot || '',
      hasAudio: Boolean(String(r.voiceSampleUrl || '').trim()),
      voiceSampleLabel: String(r.voiceSampleLabel || '').trim(),
      voiceSampleUrl: String(r.voiceSampleUrl || '').trim(),
      dubbingInstruction: String(r.dubbingInstruction || '').trim(),
    })),
  };
}

// ---------------------------------------------------------------------------
// 2. Cross-Project Asset Library (角色库 / 场景库 / 风格板)
// ---------------------------------------------------------------------------

export const ASSET_LIBRARY_CATEGORIES = [
  { id: 'character', label: '角色库', nodeType: 'character_card' },
  { id: 'scene', label: '场景库', nodeType: 'scene_card' },
  { id: 'style', label: '风格板', nodeType: 'text' },
];

const VALID_LIBRARY_CATS = new Set(ASSET_LIBRARY_CATEGORIES.map((c) => c.id));

export function validateAssetLibraryItem(raw = {}) {
  const category = String(raw?.category || '').trim().toLowerCase();
  if (!VALID_LIBRARY_CATS.has(category)) {
    return { ok: false, error: `无效资产分类: ${category || '(空)'}（仅支持 character / scene / style）` };
  }
  const title = String(raw?.title || '').trim();
  if (!title) {
    return { ok: false, error: '资产标题不能为空' };
  }
  const id = String(raw?.id || `lib_${category}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`).trim();
  const data = raw?.data && typeof raw.data === 'object' ? JSON.parse(JSON.stringify(raw.data)) : {};
  const item = {
    id,
    category,
    title,
    slotTag: String(raw?.slotTag || data?.slotTag || title).trim().replace(/^@+/, ''),
    summary: String(raw?.summary || '').trim(),
    imageUrl: String(raw?.imageUrl || data?.imageUrl || '').trim(),
    tags: Array.isArray(raw?.tags) ? raw.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    data,
    createdAt: raw?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  return { ok: true, item };
}

export function findCanvasReferencesForLibraryItem(item, nodes = []) {
  if (!item || !Array.isArray(nodes)) return [];
  const itemId = String(item.id || '').trim();
  const itemTitle = String(item.title || '').trim();
  const itemSlot = String(item.slotTag || '').trim().replace(/^@+/, '');
  const hits = [];
  for (const n of nodes) {
    if (!n) continue;
    const d = n.data || {};
    const byLibId = itemId && d.libraryAssetId === itemId;
    const bySlot = itemSlot && String(d.slotTag || '').trim().replace(/^@+/, '') === itemSlot;
    const byMention = itemSlot && (
      String(d.prompt || '').includes(`@${itemSlot}`)
      || String(d.storyPrompt || '').includes(`@${itemSlot}`)
      || String(d.caption || '').includes(`@${itemSlot}`)
    );
    const byTitle = itemTitle && n.title === itemTitle;
    if (byLibId || bySlot || byMention || byTitle) {
      hits.push({
        nodeId: n.id,
        type: n.type,
        title: n.title || n.id,
        reason: byLibId ? 'library_asset_id' : (byMention ? 'mention' : (bySlot ? 'slot_tag' : 'title')),
      });
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------
// 3. One-Click AI Action Menu Planners (Subscription-First)
// ---------------------------------------------------------------------------

export const AI_ACTION_ITEMS = [
  { id: 'extract_characters', label: '角色卡提取', modality: 'text', description: '从剧本/分镜节点提取角色名并创建空白角色卡草稿（不写入示例数据）' },
  { id: 'extract_scenes', label: '场景卡提取', modality: 'text', description: '从剧本/分镜节点提取场景并创建空白场景卡草稿' },
  { id: 'plan_storyboard', label: '分镜规划', modality: 'text', description: '按当前画布节点生成结构化分镜规划草稿与 MCP 调度命令' },
  { id: 'repair_storyboard', label: '分镜修复', modality: 'text', description: '诊断缺失提示词、未连线、STALE 或无声线绑定的镜头并生成修复计划' },
];

export function extractMentionTokensFromNodes(nodes = []) {
  const tokens = new Set();
  const re = /@([^\s@，。、；：！？,.;:!?\(\)（）\[\]]+)/g;
  for (const n of (nodes || [])) {
    const d = n?.data || {};
    const texts = [d.prompt, d.storyPrompt, d.caption];
    if (Array.isArray(d.shots)) {
      for (const s of d.shots) {
        if (s?.imgPrompt) texts.push(s.imgPrompt);
        if (s?.vidPrompt) texts.push(s.vidPrompt);
      }
    }
    for (const t of texts) {
      if (!t) continue;
      let m;
      while ((m = re.exec(String(t))) !== null) {
        const tok = m[1].trim();
        if (tok && tok.length <= 24) tokens.add(tok);
      }
    }
  }
  return Array.from(tokens);
}

export function planExtractCharacters(nodes = []) {
  const existingCharSlots = new Set(
    (nodes || [])
      .filter((n) => n?.type === 'character_card')
      .map((n) => String(n?.data?.slotTag || n?.title || '').trim().replace(/^@+/, ''))
      .filter(Boolean)
  );
  const existingSceneSlots = new Set(
    (nodes || [])
      .filter((n) => n?.type === 'scene_card')
      .map((n) => String(n?.data?.slotTag || n?.title || '').trim().replace(/^@+/, ''))
      .filter(Boolean)
  );
  const mentions = extractMentionTokensFromNodes(nodes);
  const missingNames = mentions.filter((m) => !existingCharSlots.has(m) && !existingSceneSlots.has(m));
  const drafts = (missingNames.length > 0 ? missingNames : []).map((name) => ({
    type: 'character_card',
    title: `${name} · 角色卡`,
    slotTag: name,
    data: {
      slotTag: name,
      locked: true,
      lockChecklist: { appearance: '', outfit: '', hair: '' },
      voiceSampleUrl: '',
      voiceSampleLabel: '',
      dubbingInstruction: '',
      lockNotes: 'AI 操作菜单提取草稿（待填外观/服装/发型/声音样本）',
      stale: false,
    },
  }));
  const shouldCreateBlank = drafts.length === 0;
  if (shouldCreateBlank) {
    drafts.push({
      type: 'character_card',
      title: '新角色 · 角色卡',
      slotTag: '新角色',
      data: {
        slotTag: '新角色',
        locked: true,
        lockChecklist: { appearance: '', outfit: '', hair: '' },
        voiceSampleUrl: '',
        voiceSampleLabel: '',
        dubbingInstruction: '',
        lockNotes: '待填角色设定（订阅制 Agent 可自动补全）',
        stale: false,
      },
    });
  }
  return {
    action: 'extract_characters',
    drafts,
    mcpCommand: {
      tool: 'sync_canvas_reference_nodes',
      note: '订阅制本地提取：已生成空白角色卡草稿，可交由订阅制 Agent 补全外观与三视图提示词。',
      missingMentions: missingNames,
    },
  };
}

export function planExtractScenes(nodes = []) {
  const existingSceneTitles = new Set(
    (nodes || [])
      .filter((n) => n?.type === 'scene_card')
      .map((n) => String(n?.data?.slotTag || n?.title || '').trim().replace(/^@+/, ''))
  );
  const candidates = [];
  for (const n of (nodes || [])) {
    if (n?.type === 'script' && Array.isArray(n.data?.shots)) {
      for (const s of n.data.shots) {
        const loc = String(s?.location || '').trim();
        if (loc && !existingSceneTitles.has(loc) && !candidates.includes(loc)) {
          candidates.push(loc);
        }
      }
    }
  }
  const names = candidates.length > 0 ? candidates : ['新场景'];
  const drafts = names.map((name) => ({
    type: 'scene_card',
    title: `${name} · 场景卡`,
    slotTag: name,
    data: {
      slotTag: name,
      locked: true,
      lockChecklist: { layout: '', lighting: '', colorTone: '', timeOfDay: '', anchors: '' },
      lockNotes: 'AI 操作菜单提取草稿（待填布局/光影/时段/锚点物）',
      stale: false,
    },
  }));
  return {
    action: 'extract_scenes',
    drafts,
    mcpCommand: {
      tool: 'sync_canvas_reference_nodes',
      note: '订阅制本地提取：已生成空白场景卡草稿，不调用按次计费外部 API。',
      detectedLocations: candidates,
    },
  };
}

export function planStoryboardPlan(nodes = []) {
  const charNames = (nodes || [])
    .filter((n) => n?.type === 'character_card')
    .map((n) => `@${String(n.data?.slotTag || n.title || '角色').replace(/^@+/, '')}`);
  const sceneNames = (nodes || [])
    .filter((n) => n?.type === 'scene_card')
    .map((n) => `@${String(n.data?.slotTag || n.title || '场景').replace(/^@+/, '')}`);
  const refPrefix = [...charNames, ...sceneNames].join(' ');
  const shots = [
    { num: 1, size: 'LS', move: 'push', duration: 3, imgPrompt: `${refPrefix ? refPrefix + ' ' : ''}建立镜头：交代空间构图与主光方向（待填）`, vidPrompt: '缓慢推进，保持锚点物位置稳定' },
    { num: 2, size: 'MCU', move: 'tracking', duration: 3, imgPrompt: `${refPrefix ? refPrefix + ' ' : ''}中近景：主体动作与情绪推进（待填）`, vidPrompt: '跟随镜头，注意角色服装与发型锁定' },
    { num: 3, size: 'CU', move: 'push', duration: 2, imgPrompt: `${refPrefix ? refPrefix + ' ' : ''}特写：关键道具/表情收束（待填）`, vidPrompt: '微推镜头，衔接下一镜反打轴线' },
  ];
  return {
    action: 'plan_storyboard',
    draft: {
      type: 'script',
      title: 'AI 分镜规划 · 草稿',
      data: { shots, plannedBy: 'local_action_menu' },
    },
    mcpCommand: {
      tool: 'parse_script_to_spec',
      note: '已生成 3 镜结构化分镜规划草稿，并附带当前画布 @引用。',
      refs: [...charNames, ...sceneNames],
    },
  };
}

export function planStoryboardRepair(nodes = [], edges = []) {
  const issues = [];
  const nodeIds = new Set((nodes || []).map((n) => n.id));
  const incoming = new Map();
  const outgoing = new Map();
  for (const e of (edges || [])) {
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to)) continue;
    if (!incoming.has(e.to)) incoming.set(e.to, []);
    incoming.get(e.to).push(e.from);
    if (!outgoing.has(e.from)) outgoing.set(e.from, []);
    outgoing.get(e.from).push(e.to);
  }
  const nodeMap = new Map((nodes || []).map((n) => [n.id, n]));
  for (const n of (nodes || [])) {
    if (!n) continue;
    if (n.data?.stale) {
      issues.push({ nodeId: n.id, title: n.title || n.id, severity: 'warn', code: 'STALE', fix: '重新生成或清除 STALE 标记' });
    }
    if (n.type === 'script') {
      const shots = Array.isArray(n.data?.shots) ? n.data.shots : [];
      if (shots.length === 0) {
        issues.push({ nodeId: n.id, title: n.title || n.id, severity: 'warn', code: 'EMPTY_SHOTS', fix: '补充至少 1 个分镜条目' });
      }
      shots.forEach((s, i) => {
        if (!String(s?.imgPrompt || '').trim()) {
          issues.push({ nodeId: n.id, title: `${n.title || n.id} #${s?.num || i + 1}`, severity: 'warn', code: 'MISSING_PROMPT', fix: '补充画面提示词与 @引用' });
        }
      });
    }
    if (n.type === 'video' && (incoming.get(n.id) || []).length === 0) {
      issues.push({ nodeId: n.id, title: n.title || n.id, severity: 'info', code: 'UNLINKED_VIDEO', fix: '连接上游参考节点或首帧图像节点' });
    }
    if (n.type === 'character_card') {
      if (!String(n.data?.voiceSampleUrl || '').trim() && !String(n.data?.dubbingInstruction || '').trim()) {
        issues.push({ nodeId: n.id, title: n.title || n.id, severity: 'info', code: 'MISSING_VOICE', fix: '补充声音样本或配音指令' });
      }
    }
    if (n.type === 'scene_card') {
      const lc = n.data?.lockChecklist || {};
      if (!String(lc.layout || '').trim() && !String(lc.lighting || '').trim()) {
        issues.push({ nodeId: n.id, title: n.title || n.id, severity: 'info', code: 'EMPTY_SCENE_SPEC', fix: '补充空间布局与光影方向' });
      }
    }
    // Check if character refs exist but video node has no connected character_card
    if (n.type === 'video' && (incoming.get(n.id) || []).length > 0) {
      const srcs = (incoming.get(n.id) || []).map((id) => nodeMap.get(id)).filter(Boolean);
      const hasCharRef = srcs.some((s) => s.type === 'character_card');
      if (!hasCharRef && (nodes || []).some((x) => x.type === 'character_card')) {
        issues.push({ nodeId: n.id, title: n.title || n.id, severity: 'info', code: 'NO_CHAR_BINDING', fix: '绑定角色卡以自动带上角色参考与声线' });
      }
    }
  }
  return {
    action: 'repair_storyboard',
    issueCount: issues.length,
    issues,
    mcpCommand: {
      tool: 'run_episode_qc',
      note: issues.length > 0 ? `检测到 ${issues.length} 项待修复项，已生成修复清单。` : '当前画布结构健康，无明显分镜问题。',
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Canvas Marquee Box Selection & JSON Import/Export Validation
// ---------------------------------------------------------------------------

export function rectIntersectsBox(rectA, rectB) {
  if (!rectA || !rectB) return false;
  return !(
    rectA.x + rectA.w < rectB.x ||
    rectB.x + rectB.w < rectA.x ||
    rectA.y + rectA.h < rectB.y ||
    rectB.y + rectB.h < rectA.y
  );
}

export function selectNodesInMarquee(nodes = [], marqueeRect = null, getSize = null) {
  if (!marqueeRect || !Array.isArray(nodes)) return [];
  const norm = {
    x: Math.min(Number(marqueeRect.x) || 0, (Number(marqueeRect.x) || 0) + (Number(marqueeRect.w) || 0)),
    y: Math.min(Number(marqueeRect.y) || 0, (Number(marqueeRect.y) || 0) + (Number(marqueeRect.h) || 0)),
    w: Math.abs(Number(marqueeRect.w) || 0),
    h: Math.abs(Number(marqueeRect.h) || 0),
  };
  const selected = [];
  for (const n of nodes) {
    if (!n || !n.id) continue;
    const sz = typeof getSize === 'function' ? getSize(n) : { w: 280, h: 200 };
    const box = { x: Number(n.x) || 0, y: Number(n.y) || 0, w: Number(sz.w) || 280, h: Number(sz.h) || 200 };
    if (rectIntersectsBox(norm, box)) selected.push(n.id);
  }
  return selected;
}

export function validateAndNormalizeCanvasJson(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'JSON 根节点必须是对象' };
  }
  if (!Array.isArray(parsed.nodes)) {
    return { ok: false, error: '缺少有效的 nodes 数组' };
  }
  const seenIds = new Set();
  const nodes = [];
  for (let i = 0; i < parsed.nodes.length; i += 1) {
    const raw = parsed.nodes[i];
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: `nodes[${i}] 不是有效对象` };
    }
    const id = String(raw.id || `imported_${i + 1}`).trim();
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const type = String(raw.type || 'text').trim();
    const x = Number.isFinite(Number(raw.x)) ? Number(raw.x) : 32;
    const y = Number.isFinite(Number(raw.y)) ? Number(raw.y) : 32 + i * 48;
    const data = raw.data && typeof raw.data === 'object' ? { ...raw.data } : {};
    if (type === 'character_card') {
      if (data.voiceSampleUrl === undefined) data.voiceSampleUrl = '';
      if (data.voiceSampleLabel === undefined) data.voiceSampleLabel = '';
      if (data.dubbingInstruction === undefined) data.dubbingInstruction = '';
    }
    nodes.push({
      ...raw,
      id,
      type,
      title: String(raw.title || id),
      x,
      y,
      data,
    });
  }
  const edges = Array.isArray(parsed.edges)
    ? parsed.edges.filter((e) => e && typeof e === 'object' && seenIds.has(String(e.from)) && seenIds.has(String(e.to)))
      .map((e, i) => ({
        id: String(e.id || `edge_imp_${i + 1}`),
        from: String(e.from),
        to: String(e.to),
      }))
    : [];
  const groups = Array.isArray(parsed.groups)
    ? parsed.groups.filter((g) => g && typeof g === 'object' && Array.isArray(g.nodeIds))
    : [];
  const timelineOrder = Array.isArray(parsed.timelineOrder) ? parsed.timelineOrder : [];
  const viewport = parsed.viewport && typeof parsed.viewport === 'object'
    ? {
        x: Number.isFinite(Number(parsed.viewport.x)) ? Number(parsed.viewport.x) : 40,
        y: Number.isFinite(Number(parsed.viewport.y)) ? Number(parsed.viewport.y) : 40,
        zoom: Number.isFinite(Number(parsed.viewport.zoom)) ? Math.max(0.12, Math.min(2, Number(parsed.viewport.zoom))) : 0.9,
      }
    : null;

  return {
    ok: true,
    canvas: {
      version: String(parsed.version || '1.1.0'),
      app: String(parsed.app || 'ReelNode MVP'),
      nodes,
      edges,
      groups,
      timelineOrder,
      viewport,
      referenceMeta: parsed.referenceMeta || null,
      swimlaneState: parsed.swimlaneState || null,
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Unified 4-Modality Generation Task Queue
// ---------------------------------------------------------------------------

export const QUEUE_MODALITIES = [
  { id: 'text', label: '文本' },
  { id: 'image', label: '图片' },
  { id: 'video', label: '视频' },
  { id: 'audio', label: '音频' },
];

export const QUEUE_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];
export const DEFAULT_CONCURRENCY_CAP = 3;

const VALID_MODALITIES = new Set(QUEUE_MODALITIES.map((m) => m.id));
const VALID_STATUSES = new Set(QUEUE_STATUSES);

const TOPO_META_LIMITS = {
  groupId: 120,
  source: 80,
  reason: 500,
  maxTopoLayer: 10_000,
};

const CTRL_CHARS_RE = /[\x00-\x1f\x7f]/;

export function sanitizeQueueMetaString(value, maxLen = 120) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen || CTRL_CHARS_RE.test(trimmed)) return '';
  return trimmed;
}

export function sanitizeQueueTopoLayer(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean') return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isInteger(n) && n >= 0 && n <= TOPO_META_LIMITS.maxTopoLayer ? n : null;
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= TOPO_META_LIMITS.maxTopoLayer ? value : null;
  }
  return null;
}

export function extractQueueTopologyMeta(raw = {}) {
  const groupId = sanitizeQueueMetaString(raw?.groupId, TOPO_META_LIMITS.groupId);
  const topoLayer = sanitizeQueueTopoLayer(raw?.topoLayer);
  const source = sanitizeQueueMetaString(raw?.source, TOPO_META_LIMITS.source);
  const reason = sanitizeQueueMetaString(raw?.reason, TOPO_META_LIMITS.reason);
  return { groupId, topoLayer, source, reason };
}

export function createQueueTask(raw = {}) {
  const modality = VALID_MODALITIES.has(String(raw?.modality || '').toLowerCase())
    ? String(raw.modality).toLowerCase()
    : 'text';
  const status = VALID_STATUSES.has(String(raw?.status || '').toLowerCase())
    ? String(raw.status).toLowerCase()
    : 'queued';
  const now = new Date().toISOString();
  const progress = Math.max(0, Math.min(100, Number.isFinite(Number(raw?.progress)) ? Number(raw.progress) : (status === 'succeeded' ? 100 : 0)));
  const topoMeta = extractQueueTopologyMeta(raw);
  return {
    id: String(raw?.id || `q_${modality}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`),
    modality,
    title: String(raw?.title || `${modality} 任务`).trim(),
    nodeId: String(raw?.nodeId || '').trim(),
    prompt: String(raw?.prompt || '').trim(),
    mode: 'subscription-first',
    status,
    progress,
    error: String(raw?.error || '').trim(),
    attempts: Math.max(0, Number(raw?.attempts) || 0),
    ...(topoMeta.groupId ? { groupId: topoMeta.groupId } : {}),
    ...(topoMeta.topoLayer !== null ? { topoLayer: topoMeta.topoLayer } : {}),
    ...(topoMeta.source ? { source: topoMeta.source } : {}),
    ...(topoMeta.reason ? { reason: topoMeta.reason } : {}),
    createdAt: raw?.createdAt || now,
    updatedAt: now,
  };
}

export function canStartNextTask(tasks = [], modality = 'text', caps = {}) {
  const globalCap = Math.max(1, Number(caps.global ?? DEFAULT_CONCURRENCY_CAP) || DEFAULT_CONCURRENCY_CAP);
  const perModalityCap = Math.max(1, Number(caps.perModality ?? DEFAULT_CONCURRENCY_CAP) || DEFAULT_CONCURRENCY_CAP);
  const running = (tasks || []).filter((t) => t && t.status === 'running');
  if (running.length >= globalCap) return false;
  const modRunning = running.filter((t) => t.modality === modality);
  return modRunning.length < perModalityCap;
}

export function transitionQueueTask(task, nextStatus, patch = {}) {
  if (!task || !VALID_STATUSES.has(nextStatus)) {
    return { ok: false, error: `无效任务状态: ${nextStatus}` };
  }
  const now = new Date().toISOString();
  const allowed = {
    queued: ['running', 'cancelled', 'failed', 'succeeded'],
    running: ['succeeded', 'failed', 'cancelled'],
    failed: ['queued'],
    cancelled: ['queued'],
    succeeded: ['queued'],
  };
  if (task.status !== nextStatus && !(allowed[task.status] || []).includes(nextStatus)) {
    return { ok: false, error: `不允许从 ${task.status} 转换到 ${nextStatus}` };
  }
  const updated = {
    ...task,
    ...patch,
    status: nextStatus,
    progress: patch.progress !== undefined
      ? Math.max(0, Math.min(100, Number(patch.progress)))
      : (nextStatus === 'succeeded' ? 100 : (nextStatus === 'queued' ? 0 : task.progress)),
    error: nextStatus === 'queued' || nextStatus === 'succeeded' ? '' : String(patch.error ?? task.error ?? ''),
    attempts: nextStatus === 'running' ? (Number(task.attempts || 0) + 1) : Number(task.attempts || 0),
    updatedAt: now,
  };
  return { ok: true, task: updated };
}

export function summarizeQueue(tasks = [], caps = {}) {
  const globalCap = Math.max(1, Number(caps.global ?? DEFAULT_CONCURRENCY_CAP) || DEFAULT_CONCURRENCY_CAP);
  const perModalityCap = Math.max(1, Number(caps.perModality ?? DEFAULT_CONCURRENCY_CAP) || DEFAULT_CONCURRENCY_CAP);
  const byStatus = { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 };
  const byModality = { text: 0, image: 0, video: 0, audio: 0 };
  for (const t of (tasks || [])) {
    if (!t) continue;
    if (byStatus[t.status] !== undefined) byStatus[t.status] += 1;
    if (byModality[t.modality] !== undefined) byModality[t.modality] += 1;
  }
  return {
    total: (tasks || []).length,
    activeCount: byStatus.queued + byStatus.running,
    concurrencyCap: globalCap,
    perModalityCap,
    byStatus,
    byModality,
  };
}
