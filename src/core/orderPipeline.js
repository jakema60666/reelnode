import {
  checkVideoDispatch,
  checkImageQuota,
  checkWardrobeLock,
  checkFinalQc,
  checkTranscriptNumbers,
  dialogueTextOf,
  checkPreGenerationGate,
} from './dispatchGates.js';
import {
  normalizeReferenceAudioUrls,
  normalizeTtsVoiceIds,
  normalizeVoiceIdentity,
} from './voicePipeline.js';
import { buildEscalationPlan, approveEscalationPlan } from './bridgeShotEscalation.js';
import {
  previsVideoReference,
  normalizePrevisPlan,
} from './previsStage.js';
import {
  resolveStoryboardMode,
  compileSketchStoryboard,
  SKETCH_DISPATCH_HEADER,
} from './storyboardSheet.js';
import { normalizeCutKeyframes, suggestTailReanchor } from './continuityGuards.js';
import { checkDialogueTranscript } from './dialogueAsrCheck.js';
import { buildFrustumBinding } from './frustumBinding.js';
import { validateReferenceAudioHashes } from './referenceAudioHash.js';
import { buildVlmEvidencePackage } from './vlmEvidence.js';
import { checkScriptCoverage } from './scriptCoverageGate.js';
import { validateSeamChain } from './seamContract.js';
import { evaluateReviewCitationGate } from './reviewCitationGate.js';
import { evaluateSpaceSyncGate } from './spaceSyncGate.js';
import { evaluateQuotaAutoCheck } from './quotaAutoCheck.js';
import { validateReferenceAudioTruth } from './referenceAudioTruth.js';
import { evaluateVlmJudgeEvidence } from './vlmJudgeEvidence.js';

const FALLBACK_PREVIS_DECLARATION = [
  '【预演视频·走位运镜基准】',
  '预演视频见参考附件（@视频1）。走位、站位左右与运镜时序以预演为准；预演中彩色人偶与场景色块只锁走位运镜，本身不入画，逐人替换为真人、场景替换为真实场景。',
].join('\n');

function nowIso() {
  return new Date().toISOString();
}

function firstNonEmptyString(...vals) {
  for (const v of vals) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function extLower(filePath) {
  const s = String(filePath || '').trim().split(/[?#]/)[0];
  const base = s.split(/[/\\]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot).toLowerCase() : '';
}

function normalizeArtifactPath(artifact) {
  if (typeof artifact === 'string') return artifact.trim();
  if (artifact && typeof artifact === 'object') {
    const p = artifact.path ?? artifact.relPath ?? artifact.relativePath ?? artifact.filePath;
    if (typeof p === 'string') return p.trim();
  }
  return '';
}

function collectRefUrlsFromObj(obj = {}) {
  if (!obj || typeof obj !== 'object') return [];
  const rawList = obj.referenceAudioUrls !== undefined
    ? obj.referenceAudioUrls
    : obj.reference_audio_urls;
  const fallbacks = [
    obj.referenceAudioUrl,
    obj.voice_audio_url,
    obj.voiceAudioUrl,
    obj.refAudioPath,
    obj.voiceSampleUrl,
    obj.referenceAudio,
  ].filter((v) => typeof v === 'string' && v.trim());
  const norm = normalizeReferenceAudioUrls(rawList, { fallbackUrls: fallbacks });
  return {
    urls: norm.referenceAudioUrls,
    invalid: norm.invalidReferenceAudioUrls,
  };
}

function collectVoiceIdsFromObj(obj = {}, extraMeta = {}) {
  if (!obj || typeof obj !== 'object') return { ids: [], invalid: [] };
  const rawList = obj.ttsVoiceIds !== undefined
    ? obj.ttsVoiceIds
    : obj.tts_voice_ids;
  const fallbackVoice = firstNonEmptyString(
    obj.ttsVoiceId,
    obj.tts_voice_id,
    obj.voiceId,
    obj.voice_id,
  );
  const fallbackItems = fallbackVoice
    ? [{
        voiceId: fallbackVoice,
        ttsVoiceId: fallbackVoice,
        ...(extraMeta.nodeId ? { nodeId: extraMeta.nodeId } : {}),
        ...(extraMeta.title ? { title: extraMeta.title } : {}),
      }]
    : [];
  const norm = normalizeTtsVoiceIds(rawList, { fallbackIds: fallbackItems });
  return {
    ids: norm.ttsVoiceIds,
    invalid: norm.invalidTtsVoiceIds,
  };
}

function buildCharacterVoiceLookup(pkg = {}) {
  const byKey = new Map();
  const register = (key, entry) => {
    const k = typeof key === 'string' ? key.trim() : '';
    if (!k) return;
    if (!byKey.has(k)) byKey.set(k, entry);
  };
  const chars = Array.isArray(pkg?.characters) ? pkg.characters : [];
  for (const c of chars) {
    if (!c || typeof c !== 'object') continue;
    const d = c.data && typeof c.data === 'object' ? c.data : c;
    const idn = normalizeVoiceIdentity(c);
    const id = firstNonEmptyString(c.id, c.characterId, d.id, d.characterId);
    const name = firstNonEmptyString(c.name, c.title, d.name, d.title);
    const refs = collectRefUrlsFromObj(d);
    const ids = collectVoiceIdsFromObj(d, { nodeId: id, title: name });
    const entry = {
      id,
      name,
      refUrls: Array.from(new Set([...refs.urls, ...(idn.voice_audio_url ? [idn.voice_audio_url] : [])])),
      invalidRefs: refs.invalid,
      voiceIds: ids.ids,
      invalidVoiceIds: ids.invalid,
    };
    register(id, entry);
    register(name, entry);
  }
  const voiceMap = pkg?.voiceMap && typeof pkg.voiceMap === 'object' && !Array.isArray(pkg.voiceMap)
    ? pkg.voiceMap
    : null;
  if (voiceMap) {
    for (const [k, v] of Object.entries(voiceMap)) {
      const key = String(k || '').trim();
      if (!key) continue;
      if (typeof v === 'string' && v.trim()) {
        const norm = normalizeTtsVoiceIds([{ nodeId: key, title: key, voiceId: v.trim() }]);
        register(key, {
          id: key,
          name: key,
          refUrls: [],
          invalidRefs: [],
          voiceIds: norm.ttsVoiceIds,
          invalidVoiceIds: norm.invalidTtsVoiceIds,
        });
      } else if (v && typeof v === 'object') {
        const refs = collectRefUrlsFromObj(v);
        const ids = collectVoiceIdsFromObj(v, { nodeId: key, title: key });
        const existing = byKey.get(key);
        const merged = {
          id: existing?.id || key,
          name: existing?.name || key,
          refUrls: Array.from(new Set([...(existing?.refUrls || []), ...refs.urls])),
          invalidRefs: [...(existing?.invalidRefs || []), ...refs.invalid],
          voiceIds: [...(existing?.voiceIds || []), ...ids.ids],
          invalidVoiceIds: [...(existing?.invalidVoiceIds || []), ...ids.invalid],
        };
        byKey.set(key, merged);
      }
    }
  }
  return byKey;
}

export function collectOrderVoiceCandidateUrls(pkg = {}) {
  const seen = new Set();
  const add = (urls) => {
    for (const u of urls || []) {
      if (typeof u === 'string' && u.trim()) seen.add(u.trim());
    }
  };
  add(collectRefUrlsFromObj(pkg).urls);
  for (const c of Array.isArray(pkg?.characters) ? pkg.characters : []) {
    if (!c || typeof c !== 'object') continue;
    const d = c.data && typeof c.data === 'object' ? c.data : c;
    add(collectRefUrlsFromObj(d).urls);
  }
  if (pkg?.voiceMap && typeof pkg.voiceMap === 'object' && !Array.isArray(pkg.voiceMap)) {
    for (const v of Object.values(pkg.voiceMap)) {
      if (v && typeof v === 'object') add(collectRefUrlsFromObj(v).urls);
    }
  }
  for (const seg of Array.isArray(pkg?.segments) ? pkg.segments : []) {
    if (!seg || typeof seg !== 'object') continue;
    add(collectRefUrlsFromObj(seg).urls);
    for (const shot of Array.isArray(seg.shots) ? seg.shots : []) {
      if (shot && typeof shot === 'object') add(collectRefUrlsFromObj(shot).urls);
    }
  }
  return Array.from(seen);
}

function dedupeVoiceIds(items = []) {
  const out = [];
  const seen = new Set();
  for (const item of items) {
    if (!item || !item.ttsVoiceId) continue;
    const key = `${item.nodeId || ''}\0${item.ttsVoiceId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function extractTaskDialogueLines(task = {}) {
  if (Array.isArray(task.dialogueLines) && task.dialogueLines.length > 0) {
    return task.dialogueLines
      .map((line, idx) => ({
        shotId: firstNonEmptyString(line?.shotId, `${task.segmentId || task.id || 'SEG'}:L${idx + 1}`),
        lineIndex: Number.isInteger(line?.lineIndex) ? line.lineIndex : idx,
        text: String(line?.text ?? '').trim(),
        verbatim: true,
        speakerId: firstNonEmptyString(line?.speakerId),
        voiceId: firstNonEmptyString(line?.voiceId, line?.ttsVoiceId),
        referenceAudioUrls: Array.isArray(line?.referenceAudioUrls) ? line.referenceAudioUrls : [],
      }))
      .filter((l) => l.text.length > 0);
  }
  const raw = Array.isArray(task.dialogue) ? task.dialogue : [];
  const segId = firstNonEmptyString(task.segmentId, task.id, 'SEG');
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const text = String(raw[i] ?? '').trim();
    if (!text) continue;
    out.push({
      shotId: `${segId}:L${i + 1}`,
      lineIndex: i,
      text,
      verbatim: true,
      speakerId: '',
      voiceId: '',
      referenceAudioUrls: [],
    });
  }
  return out;
}

export function collectOrderVoiceArtifacts(order = {}) {
  const out = [];
  const seen = new Set();
  const push = (art) => {
    if (!art || typeof art !== 'object') return;
    const key = firstNonEmptyString(art.id, art.voiceAudioUrl, art.audioPath);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(art);
  };
  for (const task of Array.isArray(order?.tasks) ? order.tasks : []) {
    for (const art of Array.isArray(task?.voiceArtifacts) ? task.voiceArtifacts : []) push(art);
  }
  for (const art of Array.isArray(order?.voiceArtifacts) ? order.voiceArtifacts : []) push(art);
  return out;
}

export function findOrderTask(order, taskId) {
  if (!order || !Array.isArray(order.tasks) || typeof taskId !== 'string') return null;
  const target = taskId.trim();
  if (!target) return null;
  const exact = order.tasks.find((x) => x && x.id === target);
  if (exact) return exact;
  return order.tasks.find((x) => x && x.segmentId === target && (!x.type || x.type === 'video')) || null;
}

function buildPrevisRenderInput(seg, pkg) {
  const cfg = seg?.previs && typeof seg.previs === 'object' ? seg.previs : {};
  const pkgCfg = pkg?.previs && typeof pkg.previs === 'object' ? pkg.previs : {};
  const blocking = cfg.blocking || seg?.blocking || pkgCfg.blocking || pkg?.blocking;
  const input = {};
  if (blocking !== undefined) input.blocking = blocking;
  const fields = ['durationSec', 'fps', 'width', 'height', 'aspectRatio', 'walkKeyframes', 'cameraKeyframes'];
  for (const k of fields) {
    const v = cfg[k] !== undefined ? cfg[k] : (seg?.[k] !== undefined ? seg[k] : pkgCfg[k]);
    if (v !== undefined) input[k] = v;
  }
  return input;
}

function normalizeSketchReferences(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r) => (typeof r === 'string' ? { name: r.trim() } : r))
    .filter((r) => r !== null && r !== undefined);
}

function buildPrevisTypedRef(segId, renderInput, boundPath) {
  let declaration = FALLBACK_PREVIS_DECLARATION;
  const blocking = renderInput?.blocking;
  if (blocking && typeof blocking === 'object') {
    try {
      const plan = normalizePrevisPlan(blocking, renderInput);
      if (plan && plan.ok) {
        const ref = previsVideoReference(blocking, plan, boundPath ? { path: boundPath } : {});
        if (ref && typeof ref.declaration === 'string' && ref.declaration.trim()) {
          declaration = ref.declaration;
        }
      }
    } catch {
      declaration = FALLBACK_PREVIS_DECLARATION;
    }
  }
  return {
    type: 'previs_video',
    role: 'previs_reference',
    id: `previs_${segId}`,
    name: `预演视频 ${segId}`,
    mimeType: 'video/mp4',
    segmentId: segId,
    taskId: `${segId}:previs`,
    bound: Boolean(boundPath),
    ...(boundPath ? { path: boundPath } : {}),
    declaration,
  };
}

function buildSketchTypedRef(segId, boundPath, pageIndex = 0, pageCount = 1) {
  const pageSuffix = pageIndex > 0 ? `_p${pageIndex + 1}` : '';
  return {
    type: 'storyboard',
    role: 'sketch_storyboard',
    id: `sketch_${segId}${pageSuffix}`,
    name: pageCount > 1 ? `素描故事板 ${segId} 第${pageIndex + 1}页` : `素描故事板 ${segId}`,
    mimeType: 'image/svg+xml',
    segmentId: segId,
    taskId: pageIndex > 0 ? `${segId}:sketch:p${pageIndex + 1}` : `${segId}:sketch`,
    ...(pageCount > 1 ? { pageIndex, pageCount } : {}),
    bound: Boolean(boundPath),
    ...(boundPath ? { path: boundPath } : {}),
    declaration: SKETCH_DISPATCH_HEADER,
  };
}

function syncDispatchPayload(order, segmentId) {
  if (!order || !Array.isArray(order.tasks) || !segmentId) return;
  const videoTask = order.tasks.find(
    (x) => x && x.segmentId === segmentId && (!x.type || x.type === 'video'),
  );
  if (!videoTask) return;
  const deps = order.tasks.filter(
    (x) => x && x.segmentId === segmentId && (x.type === 'previs' || x.type === 'sketch'),
  );
  if (!deps.length) return;
  const depById = new Map(deps.map((d) => [d.id, d]));
  const dependsOn = deps.map((d) => d.id);
  const blockedBy = deps.filter((d) => d.status !== 'done').map((d) => d.id);
  const sourceRefs = Array.isArray(videoTask.references)
    ? videoTask.references
    : (Array.isArray(videoTask.dispatch?.references) ? videoTask.dispatch.references : []);
  const updatedRefs = sourceRefs.map((ref) => {
    if (!ref || typeof ref !== 'object') return ref;
    const dep = ref.taskId ? depById.get(ref.taskId) : null;
    if (!dep) return { ...ref };
    const artPath = normalizeArtifactPath(dep.artifact);
    const next = { ...ref, bound: dep.status === 'done' || Boolean(artPath) };
    if (artPath) next.path = artPath;
    else delete next.path;
    return next;
  });
  videoTask.references = updatedRefs.map((r) => ({ ...r }));
  videoTask.referenceOrder = updatedRefs.map((r) => ({ ...r }));
  videoTask.dependsOn = [...dependsOn];
  videoTask.dispatch = {
    ...(videoTask.dispatch && typeof videoTask.dispatch === 'object' ? videoTask.dispatch : {}),
    references: updatedRefs.map((r) => ({ ...r })),
    referenceOrder: updatedRefs.map((r) => ({ ...r })),
    dependsOn: [...dependsOn],
    blockedBy,
    ready: blockedBy.length === 0,
  };
}

export function validateStitchOutput(stitch) {
  const errors = [];
  if (!stitch || typeof stitch !== 'object') {
    return {
      ok: false,
      code: 'STITCH_OUTPUT_INVALID',
      errors: ['缺少成片拼接校验结果'],
    };
  }
  const outputPath = typeof stitch.path === 'string' ? stitch.path.trim() : '';
  if (!outputPath) errors.push('成片路径不能为空');
  if (stitch.exists !== true) errors.push('成片文件不存在');
  const bytes = Number(stitch.bytes);
  if (!Number.isFinite(bytes) || bytes <= 0) errors.push('成片文件为空或大小无效');
  const durationSec = Number(stitch.durationSec);
  if (!Number.isFinite(durationSec) || durationSec <= 0) errors.push('成片时长无效（必须大于 0）');
  if (errors.length) {
    return { ok: false, code: 'STITCH_OUTPUT_INVALID', errors };
  }
  return {
    ok: true,
    output: {
      path: outputPath,
      ...(typeof stitch.relativePath === 'string' && stitch.relativePath.trim()
        ? { relativePath: stitch.relativePath.trim() }
        : {}),
      bytes,
      durationSec,
      ...(typeof stitch.sha256 === 'string' && stitch.sha256.trim() ? { sha256: stitch.sha256.trim() } : {}),
      ...(Number.isInteger(Number(stitch.clipCount)) && Number(stitch.clipCount) > 0
        ? { clipCount: Number(stitch.clipCount) }
        : {}),
      verifiedAt: typeof stitch.verifiedAt === 'string' && stitch.verifiedAt.trim()
        ? stitch.verifiedAt.trim()
        : nowIso(),
    },
  };
}

// 聊天派活→ReelNode订单→门禁→外部agent任务单→回填→QC→拼接
export function createOrder(pkg = {}, opts = {}) {
  const preGate = checkPreGenerationGate(pkg);
  const gates = [checkVideoDispatch(pkg), checkWardrobeLock(pkg?.characters, pkg?.shots), preGate];
  const errors = gates.flatMap((g) => g.errors || []);
  const segments = Array.isArray(pkg?.segments) ? pkg.segments : [];
  const seenIds = new Set();
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const sid = typeof seg.id === 'string' ? seg.id.trim() : '';
    if (!sid) {
      errors.push('段 ID 不能为空');
      continue;
    }
    if (seenIds.has(sid)) {
      errors.push(`段 ID 重复：${sid}`);
    } else {
      seenIds.add(sid);
    }
  }
  if (errors.length) return { ok: false, code: 'ORDER_GATE_BLOCKED', errors };

  const mode = (pkg?.mode === 'production' || pkg?.production === true)
    ? 'production'
    : (typeof pkg?.mode === 'string' && pkg.mode.trim() ? pkg.mode.trim() : 'standard');
  const isProduction = mode === 'production';

  const scriptSource = pkg?.scriptSource ?? pkg?.script ?? (pkg?.scriptBeats ? { beats: pkg.scriptBeats, lines: pkg.scriptLines } : null);
  const scriptCoverage = (scriptSource || pkg?.requireCoverage === true)
    ? checkScriptCoverage(scriptSource, segments.flatMap(seg=>Array.isArray(seg?.shots)&&seg.shots.length?seg.shots:[seg]), { approvedTrims: pkg?.approvedTrims }) : null;
  if (scriptCoverage && !scriptCoverage.ok) return { ok: false, code: 'SCRIPT_COVERAGE_INCOMPLETE', errors: scriptCoverage.issues.map(i=>i.code+': '+(i.message||'')), scriptCoverage };
  const hasSeam = segments.some(seg=>seg && (seg.seamContract||seg.exitFrame||seg.entryFrame||seg.seamOut||seg.seamIn));
  const seamContract = (hasSeam || pkg?.requireSeamContract === true) ? validateSeamChain(segments, { production: isProduction || pkg?.requireSeamContract===true }) : null;
  if (seamContract && !seamContract.ok) return { ok: false, code: seamContract.errors?.[0]?.code || 'SEAM_CONTRACT_MISMATCH', errors: (seamContract.errors||[]).map(e=>e.code+': '+(e.field||'')), seamContract };
  const reviewCitation = Array.isArray(pkg?.reviewConclusions) ? evaluateReviewCitationGate({ sourceText: pkg.sourceText, sources: pkg.sources, conclusions: pkg.reviewConclusions }) : null;
  if (reviewCitation && pkg?.requireReviewCitation === true && !reviewCitation.ok) return { ok: false, code: 'REVIEW_CITATION_INVALID', errors: reviewCitation.dropped.map(d=>d.code), reviewCitation };

  const hasSpaceData = (Array.isArray(pkg?.scenes)&&pkg.scenes.length)||segments.some(seg=>seg&&(seg.blocking||seg.coordinateSystem||seg.sceneId));
  const spaceSync = (hasSpaceData||pkg?.requireSpaceSync===true) ? evaluateSpaceSyncGate({scenes:pkg?.scenes,segments},{production:isProduction&&pkg?.requireSpaceSync===true,require:pkg?.requireSpaceSync===true}) : null;
  if (spaceSync && spaceSync.errors?.length) return { ok:false, code:'SPACE_SYNC_MISMATCH', errors:spaceSync.errors.map(e=>e.code+': '+(e.message||'')), spaceSync };
  const quotaNeeds = Array.isArray(pkg?.quotaNeeds)?pkg.quotaNeeds:(Array.isArray(pkg?.images)&&pkg.images.length?[{kind:'image',units:pkg.images.length}]:segments.length?[{kind:'video',units:segments.length}]:[]);
  const quotaCheck = (Array.isArray(pkg?.quotaPools)||pkg?.requireQuotaCheck===true) ? evaluateQuotaAutoCheck({pools:pkg?.quotaPools||[],needs:quotaNeeds},{require:pkg?.requireQuotaCheck===true,now:opts?.now}) : null;
  if (quotaCheck && quotaCheck.errors?.length) return { ok:false, code:'QUOTA_AUTO_CHECK_BLOCKED', errors:quotaCheck.errors.map(e=>e.code+': '+(e.message||'')), quotaCheck };
  const voiceTruthRefs = [...(Array.isArray(pkg?.referenceAudioMeta)?pkg.referenceAudioMeta:[]),...Object.entries(opts?.verifiedVoiceMetaByUrl||{}).map(([url,m])=>({url,...m}))];
  const voiceTruth = (voiceTruthRefs.length||pkg?.requireVoiceTruth===true) ? validateReferenceAudioTruth({characters:Array.isArray(pkg?.characters)?pkg.characters:[],refs:voiceTruthRefs,production:isProduction||pkg?.requireVoiceTruth===true}) : null;
  const voiceTruthHard=(voiceTruth?.errors||[]).filter(e=>/SHA|HASH|CONFLICT/.test(String(e.code))||pkg?.requireVoiceTruth===true);
  if (voiceTruthHard.length) return { ok:false, code:'REFERENCE_AUDIO_HASH_INVALID', errors:voiceTruthHard.map(e=>e.code+': '+(e.message||'')), voiceTruth };

  const verifiedMetaMap = opts?.verifiedVoiceMetaByUrl && typeof opts.verifiedVoiceMetaByUrl === 'object'
    ? opts.verifiedVoiceMetaByUrl
    : {};
  const charLookup = buildCharacterVoiceLookup(pkg);
  const orderRefs = collectRefUrlsFromObj(pkg);
  const orderVoiceIds = collectVoiceIdsFromObj(pkg);
  const voiceInvalidErrors = [];
  const voiceMissingErrors = [];
  const voiceUnverifiedErrors = [];
  const voiceHashErrors = [];
  if (orderRefs.invalid.length) voiceInvalidErrors.push('订单 referenceAudioUrls 包含无效条目');
  if (orderVoiceIds.invalid.length) voiceInvalidErrors.push('订单 ttsVoiceIds/voiceId 包含无效或非法字符');
  for (const entry of charLookup.values()) {
    if (entry.invalidRefs.length) voiceInvalidErrors.push(`角色 ${entry.name || entry.id} 参考音频字段非法`);
    if (entry.invalidVoiceIds.length) voiceInvalidErrors.push(`角色 ${entry.name || entry.id} voiceId 格式非法`);
  }

  const orderAggRefUrls = [];
  const orderAggRefSet = new Set();
  const orderAggVoiceIds = [];
  const orderAggRefMeta = [];
  const orderAggMetaSet = new Set();

  const previsSketchErrors = [];
  const extraWarnings = [];
  const tasks = [];
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const segId = String(seg.id).trim();
    const shots = Array.isArray(seg?.shots) ? seg.shots : [];
    const segRefs = collectRefUrlsFromObj(seg);
    const segVoiceIds = collectVoiceIdsFromObj(seg);
    if (segRefs.invalid.length) voiceInvalidErrors.push(`${segId} referenceAudioUrls 包含无效条目`);
    if (segVoiceIds.invalid.length) voiceInvalidErrors.push(`${segId} ttsVoiceIds/voiceId 包含无效或非法字符`);

    const taskRefUrls = [];
    const taskRefSet = new Set();
    const addTaskRef = (u) => {
      if (typeof u === 'string' && u.trim() && !taskRefSet.has(u.trim())) {
        taskRefSet.add(u.trim());
        taskRefUrls.push(u.trim());
      }
    };
    const taskVoiceIdsRaw = [];
    const dialogueLines = [];
    let hasDialogueInSeg = false;

    for (const u of [...segRefs.urls, ...orderRefs.urls]) addTaskRef(u);
    taskVoiceIdsRaw.push(...segVoiceIds.ids, ...orderVoiceIds.ids);

    for (let sIdx = 0; sIdx < shots.length; sIdx += 1) {
      const shot = shots[sIdx];
      if (!shot || typeof shot !== 'object') continue;
      const dText = dialogueTextOf(shot).trim();
      const speakerKey = firstNonEmptyString(shot.speakerId, shot.speaker, shot.characterId, shot.subject);
      const matchedChar = speakerKey ? (charLookup.get(speakerKey) || null) : null;
      const shotRefs = collectRefUrlsFromObj(shot);
      const shotVoiceIds = collectVoiceIdsFromObj(shot, {
        nodeId: matchedChar?.id || speakerKey,
        title: matchedChar?.name || speakerKey,
      });
      if (shotRefs.invalid.length) voiceInvalidErrors.push(`${segId}/${shot.id || sIdx + 1} referenceAudioUrls 包含无效条目`);
      if (shotVoiceIds.invalid.length) voiceInvalidErrors.push(`${segId}/${shot.id || sIdx + 1} ttsVoiceIds/voiceId 包含无效或非法字符`);

      const lineRefUrls = Array.from(new Set([
        ...shotRefs.urls,
        ...(matchedChar?.refUrls || []),
        ...segRefs.urls,
        ...orderRefs.urls,
      ]));
      const lineVoiceIds = dedupeVoiceIds([
        ...shotVoiceIds.ids,
        ...(matchedChar?.voiceIds || []),
        ...segVoiceIds.ids,
        ...orderVoiceIds.ids,
      ]);

      for (const u of lineRefUrls) addTaskRef(u);
      taskVoiceIdsRaw.push(...lineVoiceIds);

      if (dText) {
        hasDialogueInSeg = true;
        const shotId = firstNonEmptyString(shot.id, shot.shotId, `${segId}:L${sIdx + 1}`);
        const verifiedLineRefs = lineRefUrls.filter((u) => verifiedMetaMap[u]?.verified === true);
        if (isProduction) {
          const hasVoiceId = lineVoiceIds.length > 0;
          const hasVerifiedRef = verifiedLineRefs.length > 0;
          if (!hasVoiceId && !hasVerifiedRef) {
            if (lineRefUrls.length > 0) {
              voiceUnverifiedErrors.push(`${segId}/${shotId} 有对白但参考音频未经真值校验且无 voiceId`);
            } else {
              voiceMissingErrors.push(`${segId}/${shotId} 有对白但缺少已验参考音频或 voiceId`);
            }
          }
        }
        dialogueLines.push({
          shotId,
          lineIndex: sIdx,
          text: dText,
          verbatim: true,
          ...(speakerKey ? { speakerId: speakerKey } : {}),
          ...(lineVoiceIds[0]?.ttsVoiceId ? { voiceId: lineVoiceIds[0].ttsVoiceId } : {}),
          ...(lineRefUrls.length ? { referenceAudioUrls: lineRefUrls } : {}),
        });
      }
    }

    const taskVoiceIds = dedupeVoiceIds(taskVoiceIdsRaw);
    const taskRefMeta = taskRefUrls
      .map((u) => (verifiedMetaMap[u] ? { url: u, ...verifiedMetaMap[u] } : null))
      .filter(Boolean);
    if (taskRefMeta.length) {
      const hashCheck = validateReferenceAudioHashes(taskRefMeta, { production: isProduction });
      for (const e of hashCheck.errors) voiceHashErrors.push(`${segId} 参考音哈希校验失败：${e.message || e.code || e}`);
      for (const w of hashCheck.warnings) extraWarnings.push(`${segId} 参考音哈希警告：${w.message || w.code || w}`);
    }
    const hasTaskVoiceDispatch = taskRefUrls.length > 0 || taskVoiceIds.length > 0 || taskRefMeta.length > 0;
    const taskVoiceVerified = hasTaskVoiceDispatch && (
      taskRefMeta.some((m) => m.verified === true)
      || (taskVoiceIds.length > 0 && taskRefUrls.every((u) => verifiedMetaMap[u]?.verified === true))
    );

    if (hasTaskVoiceDispatch) {
      for (const u of taskRefUrls) {
        if (!orderAggRefSet.has(u)) {
          orderAggRefSet.add(u);
          orderAggRefUrls.push(u);
        }
      }
      orderAggVoiceIds.push(...taskVoiceIds);
      for (const m of taskRefMeta) {
        if (m.url && !orderAggMetaSet.has(m.url)) {
          orderAggMetaSet.add(m.url);
          orderAggRefMeta.push(m);
        }
      }
    }

    const previsBoundPath = firstNonEmptyString(
      seg.previsVideoPath,
      seg.previs?.videoPath,
      seg.previs?.path,
    );
    const sketchBoundPath = firstNonEmptyString(
      seg.sketchPath,
      seg.sketch?.path,
      seg.sketch?.svgPath,
    );
    const needPrevis = isProduction
      || Boolean(seg.previs)
      || Boolean(pkg.previs)
      || Boolean(seg.blocking)
      || Boolean(previsBoundPath);
    const needSketch = isProduction
      || Boolean(seg.sketch)
      || Boolean(pkg.sketch)
      || resolveStoryboardMode(pkg?.storyboardMode, seg.storyboardMode) === 'sketch'
      || Boolean(sketchBoundPath);

    const depIds = [];
    const typedRefs = [];

    if (needPrevis) {
      const renderInput = buildPrevisRenderInput(seg, pkg);
      const hasBlocking = Boolean(renderInput.blocking && typeof renderInput.blocking === 'object');
      if (!hasBlocking && !previsBoundPath) {
        if (isProduction) {
          previsSketchErrors.push(`${segId} 缺预演输入（需 blocking 或预绑定 previsVideoPath）`);
        } else {
          extraWarnings.push(`${segId} 预演任务缺 blocking 输入，渲染时将失败`);
        }
      }
      const taskId = `${segId}:previs`;
      tasks.push({
        id: taskId,
        type: 'previs',
        kind: 'previs_video',
        segmentId: segId,
        engine: 'local-previs',
        status: previsBoundPath ? 'bound' : 'pending',
        required: true,
        renderInput,
        expectedArtifact: { ext: '.mp4', mimeType: 'video/mp4' },
        ...(previsBoundPath ? { artifact: previsBoundPath } : {}),
      });
      depIds.push(taskId);
      typedRefs.push(buildPrevisTypedRef(segId, renderInput, previsBoundPath));
    }

    if (needSketch) {
      const sketchCfg = seg.sketch && typeof seg.sketch === 'object' ? seg.sketch : {};
      const pkgSketchCfg = pkg?.sketch && typeof pkg.sketch === 'object' ? pkg.sketch : {};
      const aspect = firstNonEmptyString(sketchCfg.aspect, seg.aspect, pkgSketchCfg.aspect, pkg.aspect) || '16:9';
      const references = normalizeSketchReferences(
        sketchCfg.references ?? pkgSketchCfg.references ?? seg.referenceImages,
      );
      const compiled = compileSketchStoryboard({ shots, references, aspect });
      if (!compiled.ok && !sketchBoundPath) {
        if (isProduction) {
          previsSketchErrors.push(`${segId} 缺素描故事板输入（shots 无可编译文本且无预绑定 sketchPath）`);
        } else {
          extraWarnings.push(`${segId} 素描任务缺可编译 shots 输入，渲染时将失败`);
        }
      }
      // >6 shots split into pages: one sketch task + typed ref per page,
      // never silently drop pages beyond the first.
      const pageCount = compiled.ok ? compiled.pageCount : 1;
      for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
        const taskId = pageIndex > 0 ? `${segId}:sketch:p${pageIndex + 1}` : `${segId}:sketch`;
        const boundPath = pageIndex === 0 ? sketchBoundPath : '';
        tasks.push({
          id: taskId,
          type: 'sketch',
          kind: 'sketch_storyboard',
          segmentId: segId,
          engine: 'local-sketch',
          status: boundPath ? 'bound' : 'pending',
          required: true,
          renderInput: {
            shots,
            aspect,
            references,
            pageIndex,
            pageCount,
          },
          expectedArtifact: { ext: '.svg', mimeType: 'image/svg+xml', altExts: ['.png'] },
          ...(boundPath ? { artifact: boundPath } : {}),
        });
        depIds.push(taskId);
        typedRefs.push(buildSketchTypedRef(segId, boundPath, pageIndex, pageCount));
      }
    }

    const voiceDispatchPayload = hasTaskVoiceDispatch
      ? {
          verified: taskVoiceVerified,
          referenceAudioUrls: taskRefUrls,
          ttsVoiceIds: taskVoiceIds,
          referenceAudioMeta: taskRefMeta,
          ...(taskVoiceIds[0]?.ttsVoiceId ? { voiceId: taskVoiceIds[0].ttsVoiceId } : {}),
        }
      : null;

    let normalizedCutKeyframes = null;
    if (seg.cutKeyframes !== undefined && seg.cutKeyframes !== null) {
      const kfNorm = normalizeCutKeyframes(seg.cutKeyframes);
      for (const w of kfNorm.warnings) {
        if (w?.message) extraWarnings.push(`${segId} ${w.message}`);
      }
      if (kfNorm.keyframes.length > 0) {
        normalizedCutKeyframes = kfNorm.keyframes.map((k) => ({ ...k }));
      }
    }
    let frustumBinding = null;
    const blockingTable = seg.blocking || seg.blockingTable || null;
    if (blockingTable && typeof blockingTable === 'object') {
      try {
        frustumBinding = buildFrustumBinding(
          blockingTable,
          Array.isArray(seg.referenceImages) ? seg.referenceImages : (Array.isArray(pkg.referenceImages) ? pkg.referenceImages : []),
          { aspectRatio: seg.aspect || pkg.aspect || pkg.aspectRatio },
        );
        for (const w of frustumBinding.warnings || []) {
          extraWarnings.push(`${segId} 视锥绑图警告：${w.message || w.code || w}`);
        }
      } catch (e) {
        extraWarnings.push(`${segId} 视锥绑图失败（不阻断派发）：${e.message}`);
      }
    }
    const videoTask = {
      type: 'video',
      engine: seg.engine || 'flow',
      segmentId: segId,
      ...(seg.firstFrame ? { firstFrame: seg.firstFrame } : {}),
      ...(seg.seamMode ? { seamMode: seg.seamMode } : {}),
      ...(seg.tailFrame ? { tailFrame: seg.tailFrame } : {}),
      ...(Array.isArray(seg.referenceImages) && seg.referenceImages.length ? { referenceImages: seg.referenceImages } : {}),
      dialogue: shots.map((s) => dialogueTextOf(s)),
      ...(dialogueLines.length ? { dialogueLines } : {}),
      ...(frustumBinding ? { frustumBinding, frustumDeclaration: frustumBinding.declaration } : {}),
      ...((normalizedCutKeyframes || seg.relayDepth !== undefined || seg.tailSharpness !== undefined)
        ? { planningOnly: {
            ...(normalizedCutKeyframes ? { cutKeyframes: normalizedCutKeyframes } : {}),
            ...((seg.relayDepth !== undefined || seg.tailSharpness !== undefined)
              ? { tailReanchorSuggestion: suggestTailReanchor({
                  relayDepth: seg.relayDepth, tailSharpness: seg.tailSharpness,
                  keyframeSharpness: seg.keyframeSharpness,
                  prevCharacters: seg.prevCharacters || [], nextCharacters: seg.nextCharacters || seg.characters || [],
                  sceneChanged: seg.sceneChanged === true,
                }) }
              : {}),
          } }
        : {}),
      ...(voiceDispatchPayload
        ? {
            referenceAudioUrls: [...voiceDispatchPayload.referenceAudioUrls],
            ttsVoiceIds: voiceDispatchPayload.ttsVoiceIds.map((v) => ({ ...v })),
            referenceAudioMeta: voiceDispatchPayload.referenceAudioMeta.map((m) => ({ ...m })),
            ...(voiceDispatchPayload.voiceId ? { voiceId: voiceDispatchPayload.voiceId } : {}),
            voiceDispatch: voiceDispatchPayload,
          }
        : {}),
      status: 'pending',
    };
    if (depIds.length > 0 || voiceDispatchPayload) {
      if (depIds.length > 0) {
        videoTask.references = typedRefs.map((r) => ({ ...r }));
        videoTask.referenceOrder = typedRefs.map((r) => ({ ...r }));
        videoTask.dependsOn = [...depIds];
      }
      videoTask.dispatch = {
        ...(depIds.length > 0
          ? {
              references: typedRefs.map((r) => ({ ...r })),
              referenceOrder: typedRefs.map((r) => ({ ...r })),
              dependsOn: [...depIds],
              blockedBy: [...depIds],
              ready: false,
            }
          : {
              blockedBy: [],
              ready: true,
            }),
        ...(voiceDispatchPayload
          ? {
              voiceDispatch: {
                ...voiceDispatchPayload,
                referenceAudioUrls: [...voiceDispatchPayload.referenceAudioUrls],
                ttsVoiceIds: voiceDispatchPayload.ttsVoiceIds.map((v) => ({ ...v })),
                referenceAudioMeta: voiceDispatchPayload.referenceAudioMeta.map((m) => ({ ...m })),
              },
              referenceAudioUrls: [...voiceDispatchPayload.referenceAudioUrls],
              ttsVoiceIds: voiceDispatchPayload.ttsVoiceIds.map((v) => ({ ...v })),
              referenceAudioMeta: voiceDispatchPayload.referenceAudioMeta.map((m) => ({ ...m })),
              ...(voiceDispatchPayload.voiceId ? { voiceId: voiceDispatchPayload.voiceId } : {}),
            }
          : {}),
      };
    }
    if (frustumBinding) {
      videoTask.dispatch = videoTask.dispatch || { blockedBy: [...depIds], ready: depIds.length === 0 };
      videoTask.dispatch.frustumBinding = frustumBinding;
      videoTask.dispatch.frustumDeclaration = frustumBinding.declaration;
    }
    if (!hasDialogueInSeg && isProduction && hasTaskVoiceDispatch) {
      // keep voiceDispatch metadata attached even for silent segments when explicitly provided
    }
    tasks.push(videoTask);
  }

  if (voiceInvalidErrors.length) {
    return { ok: false, code: 'VOICE_TTS_ID_INVALID', errors: voiceInvalidErrors };
  }
  if (voiceMissingErrors.length) {
    return { ok: false, code: 'VOICE_BINDING_MISSING', errors: voiceMissingErrors };
  }
  if (voiceUnverifiedErrors.length) {
    return { ok: false, code: 'VOICE_REFERENCE_NOT_VERIFIED', errors: voiceUnverifiedErrors };
  }
  if (voiceHashErrors.length) {
    return { ok: false, code: 'REFERENCE_AUDIO_HASH_INVALID', errors: voiceHashErrors };
  }
  if (previsSketchErrors.length) {
    return { ok: false, code: 'PREVIS_SKETCH_INPUT_MISSING', errors: previsSketchErrors };
  }

  const projectId = typeof pkg.projectId === 'string' && pkg.projectId.trim()
    ? pkg.projectId.trim()
    : undefined;
  const dedupedOrderVoiceIds = dedupeVoiceIds(orderAggVoiceIds);
  const hasOrderVoiceDispatch = orderAggRefUrls.length > 0 || dedupedOrderVoiceIds.length > 0;
  const ts = nowIso();
  const warnings = [...(Array.isArray(preGate.warnings) ? preGate.warnings : []), ...extraWarnings];
  return {
    ok: true,
    order: {
      id: pkg.id || 'order',
      ...(projectId ? { projectId } : {}),
      mode,
      ...(pkg.requireVoiceTts === true ? { requireVoiceTts: true } : {}),
      status: 'dispatched',
      revision: 1,
      createdAt: ts,
      updatedAt: ts,
      tasks,
      ...(hasOrderVoiceDispatch
        ? {
            voiceDispatch: {
              verified: orderAggRefMeta.some((m) => m.verified === true)
                || (dedupedOrderVoiceIds.length > 0 && orderAggRefUrls.every((u) => verifiedMetaMap[u]?.verified === true)),
              referenceAudioUrls: orderAggRefUrls,
              ttsVoiceIds: dedupedOrderVoiceIds,
              referenceAudioMeta: orderAggRefMeta,
            },
          }
        : {}),
       ...(scriptCoverage?{scriptCoverage}:{}), ...(seamContract?{seamContract}:{}), ...(reviewCitation?{reviewCitation}:{}), ...(spaceSync?{spaceSync}:{}), ...(quotaCheck?{quotaCheck}:{}), ...(voiceTruth?{voiceTruth}:{}),
      preGeneration: {
        genreProfile: preGate.genreProfile,
        warnings: preGate.warnings,
        causal: preGate.causal,
        pronunciation: preGate.pronunciation,
      },
    },
    warnings,
  };
}

// 桥镜只提案不入队；用户批准后才插入待派发任务，下游标 stale 不自动重跑
export function proposeBridgeTask(order, input = {}) {
  if (!order || !Array.isArray(order.tasks)) return { ok: false, code: 'ORDER_INVALID', errors: ['订单无效'] };
  let plan;
  try {
    plan = buildEscalationPlan({
      ...input,
      anchorId: input.anchorId || input.anchorShotId || input.segmentId,
      existingIds: order.tasks.map((t) => t.segmentId || t.id),
    });
  } catch (e) { return { ok: false, code: e.code || 'BRIDGE_PROPOSAL_INVALID', errors: [e.message] }; }
  plan = { ...plan, id: input.id || `bridge-${(order.bridgeProposals || []).length + 1}-${plan.anchorId}` };
  order.bridgeProposals = [...(order.bridgeProposals || []), plan];
  order.updatedAt = nowIso();
  return { ok: true, order, proposal: plan };
}
export function applyApprovedBridgeProposal(order, proposalId, actor) {
  const plan = (order?.bridgeProposals || []).find((p) => p.id === proposalId || p.planId === proposalId);
  if (!plan) return { ok: false, code: 'PROPOSAL_NOT_FOUND', errors: ['桥镜提案不存在'] };
  let approved;
  try { approved = approveEscalationPlan(plan, actor); } catch (e) {
    return { ok: false, code: e.code || 'APPROVER_NOT_USER', errors: [e.message] };
  }
  order.bridgeProposals = order.bridgeProposals.map((p) => (p === plan ? approved : p));
  const childIds = approved.childIds || approved.bridgeShotIds || approved.allocatedIds || [];
  const anchorId = approved.anchorShotId || approved.anchorId;
  let anchorIdx = order.tasks.findIndex(
    (t) => t && (t.id === anchorId || (t.segmentId === anchorId && (!t.type || t.type === 'video'))),
  );
  if (anchorIdx < 0) anchorIdx = order.tasks.findIndex((t) => (t.segmentId || t.id) === anchorId);
  const insertAt = anchorIdx >= 0 ? anchorIdx + 1 : order.tasks.length;
  const newTasks = childIds.map((id) => ({ type: 'video', engine: 'flow', segmentId: id, dialogue: [], status: 'pending', bridgeShot: true }));
  order.tasks.splice(insertAt, 0, ...newTasks);
  order.tasks.slice(insertAt + newTasks.length).forEach((t) => { t.stalePendingConfirmation = true; });
  if (order.status === 'qc') order.status = 'running';
  order.updatedAt = nowIso();
  return { ok: true, order, proposal: approved };
}

export function planImages(pkg = {}, pools = []) {
  const images = Array.isArray(pkg?.images) ? pkg.images : [];
  const q = checkImageQuota(pools, images.length);
  if (!q.ok) return { ok: false, code: 'QUOTA_BLOCKED', errors: q.errors };
  return { ok: true, tasks: images.map((i) => ({ type: 'image', engine: i.engine || 'gemini', id: i.id, status: 'pending' })) };
}

export function acceptResult(order, taskId, artifact, opts = {}) {
  if (!order || !Array.isArray(order.tasks)) {
    return { ok: false, code: 'ORDER_INVALID', errors: ['订单无效'] };
  }
  if (order.status === 'stitched') {
    return { ok: false, code: 'ORDER_ALREADY_FINISHED', errors: ['订单已完成拼接，禁止继续回填'] };
  }
  if (typeof taskId !== 'string' || !taskId.trim()) {
    return { ok: false, code: 'TASK_NOT_FOUND', errors: ['任务不存在'] };
  }
  const artifactStr = normalizeArtifactPath(artifact);
  if (!artifactStr) {
    return { ok: false, code: 'ARTIFACT_INVALID', errors: ['产物路径不能为空'] };
  }
  const t = findOrderTask(order, taskId);
  if (!t) return { ok: false, code: 'TASK_NOT_FOUND', errors: ['任务不存在'] };

  const isPrevis = t.type === 'previs';
  const isSketch = t.type === 'sketch';
  const isVideo = !t.type || t.type === 'video';
  const ext = extLower(artifactStr);

  if (isPrevis) {
    if (ext !== '.mp4') {
      return { ok: false, code: 'ARTIFACT_INVALID', errors: [`预演产物必须为 .mp4 文件：${artifactStr}`] };
    }
  } else if (isSketch) {
    if (ext !== '.svg' && ext !== '.png') {
      return { ok: false, code: 'ARTIFACT_INVALID', errors: [`素描产物必须为 .svg 或 .png 文件：${artifactStr}`] };
    }
  }

  if (isPrevis || isSketch) {
    const meta = opts && opts.artifactMeta && typeof opts.artifactMeta === 'object'
      ? opts.artifactMeta
      : null;
    if (!meta) {
      return {
        ok: false,
        code: 'ARTIFACT_VERIFICATION_REQUIRED',
        errors: [`任务 ${t.id || t.segmentId} 回填必须提供真文件校验元数据 artifactMeta`],
      };
    }
    const mediaErrors = [];
    if (meta.exists !== true) mediaErrors.push('产物文件不存在（exists !== true）');
    const bytes = Number(meta.bytes);
    if (!Number.isFinite(bytes) || bytes <= 0) mediaErrors.push('产物文件为空或大小无效（bytes <= 0）');
    if (isPrevis) {
      if (meta.ftyp !== true) mediaErrors.push('预演视频缺少有效 MP4 ftyp 头');
      const dur = Number(meta.durationSec);
      if (!Number.isFinite(dur) || dur <= 0) mediaErrors.push('预演视频时长无效（durationSec <= 0）');
      if (meta.format !== undefined && meta.format !== null && String(meta.format).trim() !== '') {
        if (String(meta.format).trim().toLowerCase() !== 'mp4') {
          mediaErrors.push(`预演视频 format 必须为 mp4，实际：${meta.format}`);
        }
      }
    } else if (isSketch) {
      const expectedFmt = ext === '.png' ? 'png' : 'svg';
      const fmt = typeof meta.format === 'string' ? meta.format.trim().toLowerCase() : '';
      if (fmt !== 'svg' && fmt !== 'png') {
        mediaErrors.push(`素描产物 format 必须为 svg 或 png，实际：${meta.format ?? '(空)'}`);
      } else if (fmt !== expectedFmt) {
        mediaErrors.push(`素描产物 format（${fmt}）与扩展名（${ext}）不一致`);
      }
      if (meta.width !== undefined && meta.width !== null) {
        const w = Number(meta.width);
        if (!Number.isFinite(w) || w <= 0) mediaErrors.push('素描产物 width 必须 > 0');
      }
      if (meta.height !== undefined && meta.height !== null) {
        const h = Number(meta.height);
        if (!Number.isFinite(h) || h <= 0) mediaErrors.push('素描产物 height 必须 > 0');
      }
    }
    if (mediaErrors.length) {
      return { ok: false, code: 'ARTIFACT_INVALID_MEDIA', errors: mediaErrors };
    }
  }

  const warnings = [];
  if (isVideo) {
    const segId = t.segmentId;
    const deps = segId
      ? order.tasks.filter((x) => x && x.segmentId === segId && (x.type === 'previs' || x.type === 'sketch'))
      : [];
    const hasMode = typeof order.mode === 'string' && order.mode.trim().length > 0;
    if (deps.length > 0) {
      const incompleteDeps = deps.filter((d) => d.status !== 'done');
      if (incompleteDeps.length > 0) {
        const depIds = incompleteDeps.map((d) => d.id || d.segmentId).join(', ');
        if (order.mode === 'production') {
          return {
            ok: false,
            code: 'PREVIS_SKETCH_MISSING',
            errors: [`段 ${segId} 预演/素描任务未完成，禁止回填视频：${depIds}`],
          };
        }
        warnings.push(`段 ${segId} 预演/素描任务未完成（非 production 模式兼容放行）：${depIds}`);
      }
    } else if (!hasMode) {
      warnings.push('旧订单无预演/素描任务，兼容放行');
    }
  }

  const ts = nowIso();
  t.status = 'done';
  t.artifact = artifactStr;
  if (opts && opts.artifactMeta && typeof opts.artifactMeta === 'object') {
    t.artifactMeta = { ...opts.artifactMeta };
  }
  t.updatedAt = ts;
  if (isPrevis || isSketch) {
    syncDispatchPayload(order, t.segmentId);
  }
  order.status = order.tasks.every((x) => x.status === 'done') ? 'qc' : 'running';
  order.updatedAt = ts;
  return { ok: true, order, warnings };
}

export function finishOrder(order, qc = {}, stitch = null, opts = {}) {
  if (!order || !Array.isArray(order.tasks) || order.tasks.length === 0) {
    return { ok: false, code: 'ORDER_TASKS_INCOMPLETE', errors: ['订单无有效任务'] };
  }
  if (order.status === 'stitched') {
    return { ok: false, code: 'ORDER_ALREADY_FINISHED', errors: ['订单已完成拼接'] };
  }
  const hasMode = typeof order.mode === 'string' && order.mode.trim().length > 0;
  const hasPrevisOrSketch = order.tasks.some((t) => t && (t.type === 'previs' || t.type === 'sketch'));
  const warnings = [];

  if (order.mode === 'production') {
    const segIds = [];
    const seen = new Set();
    for (const t of order.tasks) {
      // Bridge shots are extra video tasks, not production segments:
      // they carry no previs/sketch requirement of their own.
      if (!t || t.bridgeShot || (t.type && t.type !== 'video')) continue;
      const sid = typeof t.segmentId === 'string' ? t.segmentId.trim() : '';
      if (sid && !seen.has(sid)) {
        seen.add(sid);
        segIds.push(sid);
      }
    }
    const missingErrors = [];
    for (const sid of segIds) {
      const previsTask = order.tasks.find((t) => t && t.segmentId === sid && t.type === 'previs');
      const sketchTasks = order.tasks.filter((t) => t && t.segmentId === sid && t.type === 'sketch');
      if (!previsTask) missingErrors.push(`段 ${sid} 缺少预演任务（${sid}:previs）`);
      else if (previsTask.status !== 'done' || !normalizeArtifactPath(previsTask.artifact)) {
        missingErrors.push(`段 ${sid} 预演任务未完成（${previsTask.id || `${sid}:previs`}）`);
      }
      if (!sketchTasks.length) missingErrors.push(`段 ${sid} 缺少素描任务（${sid}:sketch）`);
      for (const sketchTask of sketchTasks) {
        if (sketchTask.status !== 'done' || !normalizeArtifactPath(sketchTask.artifact)) {
          missingErrors.push(`段 ${sid} 素描任务未完成（${sketchTask.id || `${sid}:sketch`}）`);
        }
      }
    }
    if (missingErrors.length) {
      return { ok: false, code: 'PREVIS_SKETCH_MISSING', errors: missingErrors };
    }
  } else if (!hasMode && !hasPrevisOrSketch) {
    warnings.push('旧订单无预演/素描任务，兼容放行');
  }

  const incomplete = order.tasks.filter((t) => t?.status !== 'done' || !normalizeArtifactPath(t?.artifact));
  if (incomplete.length) {
    const ids = incomplete.map((t) => t?.id || t?.segmentId || 'UNKNOWN').join(', ');
    return {
      ok: false,
      code: 'ORDER_TASKS_INCOMPLETE',
      errors: [`存在未完成或缺少产物的任务：${ids}`],
    };
  }
  const g = checkFinalQc(qc || {});
  if (!g.ok) return { ok: false, code: g.code, errors: g.errors };

  // Voice artifacts & transcript number QC consumption
  const voiceArtifacts = collectOrderVoiceArtifacts(order);
  const allDialogueLines = [];
  for (const task of order.tasks) {
    if (!task || (task.type && task.type !== 'video')) continue;
    for (const line of extractTaskDialogueLines(task)) {
      allDialogueLines.push({ taskId: task.id || task.segmentId || 'VIDEO', segmentId: task.segmentId, ...line });
    }
  }
  const coveredSet = new Set(
    voiceArtifacts
      .filter((a) => a && a.verified !== false)
      .map((a) => (a.textSha256 ? `h:${a.textSha256}` : `t:${String(a.text || '').trim()}`)),
  );
  const uncoveredLines = opts?.voiceQc && Array.isArray(opts.voiceQc.uncoveredLines)
    ? opts.voiceQc.uncoveredLines
    : allDialogueLines.filter((l) => !coveredSet.has(`t:${l.text}`));
  if ((qc?.requireVoiceArtifacts === true || order.requireVoiceTts === true) && allDialogueLines.length > 0) {
    if (voiceArtifacts.length === 0 || uncoveredLines.length > 0) {
      return {
        ok: false,
        code: 'VOICE_ARTIFACTS_MISSING',
        errors: [`存在 ${uncoveredLines.length || allDialogueLines.length} 句逐字台词缺少已验 TTS voiceArtifacts`],
      };
    }
  }
  const scriptText = allDialogueLines.map((l) => l.text).join(' ');
  const transcriptText = typeof qc?.transcript === 'string' ? qc.transcript.trim() : '';
  const numberCheck = transcriptText && scriptText
    ? checkTranscriptNumbers(transcriptText, scriptText)
    : null;
  if (numberCheck && !numberCheck.ok) {
    return {
      ok: false,
      code: 'TRANSCRIPT_NUMBER_MISMATCH',
      errors: numberCheck.errors,
    };
  }

  const dialogueAsrCheck = allDialogueLines.length
    ? checkDialogueTranscript(allDialogueLines, qc?.transcript ?? qc?.transcriptSegments ?? null, {
        pinyinMap: qc?.pinyinMap,
      })
    : null;
  if (dialogueAsrCheck && qc?.requireTranscript === true && dialogueAsrCheck.status === 'indeterminate') {
    return { ok: false, code: 'DIALOGUE_TRANSCRIPT_MISSING', errors: ['要求 ASR 转写但无转写文本，拼音校验 indeterminate，不假过'], dialogueAsrCheck };
  }
  if (dialogueAsrCheck?.status === 'severe') {
    return {
      ok: false,
      code: 'DIALOGUE_ASR_MISMATCH',
      errors: dialogueAsrCheck.issues.filter((i) => i.severe).map((i) => i.message || i.code),
      dialogueAsrCheck,
    };
  }
  const vlmDiagnostics = qc?.diagnostics || opts?.diagnostics || null;
  const vlmEvidence = vlmDiagnostics
    ? buildVlmEvidencePackage(vlmDiagnostics, {
        speechType: qc?.speechType || (allDialogueLines.length ? 'on_screen_dialogue' : 'silent'),
      })
    : null;
  if (qc?.requireVlmEvidence === true && (!vlmEvidence || vlmEvidence.verdict === 'indeterminate')) {
    return {
      ok: false,
      code: 'VLM_EVIDENCE_INCOMPLETE',
      errors: ['要求 VLM 三图证据但证据不完整（indeterminate），不假过'],
      vlmEvidence,
    };
  }

  const vlmJudge = (qc?.vlmJudge||qc?.judgeResult||qc?.requireVlmJudge===true) ? evaluateVlmJudgeEvidence({judgeResult:qc?.vlmJudge||qc?.judgeResult||null,diagnostics:vlmDiagnostics||vlmEvidence}) : null;
  if (qc?.requireVlmJudge===true && (!vlmJudge||vlmJudge.verdict==='indeterminate')) return {ok:false,code:'VLM_JUDGE_EVIDENCE_INCOMPLETE',errors:['要求 VLM 裁判证据但引证/时间锚不完整，不假过'],vlmJudge};

  const s = validateStitchOutput(stitch);
  if (!s.ok) return { ok: false, code: s.code, errors: s.errors };

  const totalVoiceDurationSec = Math.round(
    voiceArtifacts.reduce((sum, a) => sum + (Number.isFinite(Number(a?.durationSec)) ? Number(a.durationSec) : 0), 0) * 1000,
  ) / 1000;
  const resolvedVoiceQc = opts?.voiceQc && typeof opts.voiceQc === 'object'
    ? {
        ...opts.voiceQc,
        ...(numberCheck ? { numberCheck } : {}),
      }
    : (voiceArtifacts.length > 0 || numberCheck
        ? {
            verified: voiceArtifacts.every((a) => a.verified !== false),
            artifactCount: voiceArtifacts.length,
            totalDialogueLines: allDialogueLines.length,
            coveredDialogueLines: Math.max(0, allDialogueLines.length - uncoveredLines.length),
            uncoveredLines,
            totalDurationSec: totalVoiceDurationSec,
            artifacts: voiceArtifacts.map((a) => ({
              id: a.id || null,
              taskId: a.taskId || null,
              segmentId: a.segmentId || null,
              shotId: a.shotId || null,
              text: a.text || '',
              textSha256: a.textSha256 || null,
              voiceId: a.voiceId || '',
              voiceAudioUrl: a.voiceAudioUrl || '',
              durationSec: a.durationSec ?? null,
              sampleRate: a.sampleRate ?? null,
              codec: a.codec || null,
              sha256: a.sha256 || null,
              engine: a.engine || null,
              verified: a.verified !== false,
            })),
            ...(numberCheck ? { numberCheck } : {}),
          }
        : null);

  const ts = nowIso();
  order.status = 'stitched';
  order.qc = {
    ...qc,
    ...(resolvedVoiceQc
      ? {
          voiceArtifacts: {
            count: resolvedVoiceQc.artifactCount,
            totalDurationSec: resolvedVoiceQc.totalDurationSec,
            coveredDialogueLines: resolvedVoiceQc.coveredDialogueLines,
            totalDialogueLines: resolvedVoiceQc.totalDialogueLines,
            verified: resolvedVoiceQc.verified,
            ids: (resolvedVoiceQc.artifacts || []).map((a) => a.id).filter(Boolean),
          },
        }
      : {}),
  };
  if (dialogueAsrCheck) order.dialogueAsrCheck = dialogueAsrCheck;
  if (vlmEvidence) order.vlmEvidence = vlmEvidence;
  if (vlmJudge) order.vlmJudge = vlmJudge;
  if (resolvedVoiceQc) {
    order.voiceQc = resolvedVoiceQc;
  }
  order.output = {
    ...s.output,
    ...(resolvedVoiceQc && resolvedVoiceQc.artifactCount > 0
      ? {
          voiceArtifacts: {
            count: resolvedVoiceQc.artifactCount,
            totalDurationSec: resolvedVoiceQc.totalDurationSec,
            verified: resolvedVoiceQc.verified,
          },
        }
      : {}),
  };
  order.finishedAt = ts;
  order.updatedAt = ts;
  return { ok: true, order, warnings, ...(resolvedVoiceQc ? { voiceQc: resolvedVoiceQc } : {}) };
}
