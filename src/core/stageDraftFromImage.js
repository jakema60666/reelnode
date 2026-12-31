/**
 * ReelNode — image-to-staging draft （识图搭景）.
 *
 * A vision model reads <=4 reference images and returns objects JSON
 * (actors / anchors / camera). This module turns that JSON into a
 * blocking-table DRAFT, runs it through the existing blocking gates
 * (coordinate registry / five elements / axis), and marks it
 * pending-confirmation: a draft never enters the production gate until a
 * human confirms it (confirmStageDraft). The vision call itself is the
 * caller's (agent / subscription model); buildVisionPrompt gives the
 * exact contract so any vision model can fill it. No fake inference here.
 */
import {
  normalizeBlockingTable, validateBlocking, compileBlockingDeclaration,
  buildTopDownBlockingSvg, round2, normalizeDeg, POSTURES,
} from './blockingStage.js';

export const STAGE_DRAFT_SCHEMA_VERSION = '1.0.0';
export const MAX_REFERENCE_IMAGES = 4;

const cleanStr = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const num = (v, d = NaN) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Prompt contract for the vision model (reference images attached by caller). */
export function buildVisionPrompt(opts = {}) {
  const cast = Array.isArray(opts.cast) ? opts.cast.map(cleanStr).filter(Boolean) : [];
  return [
    '你是站位搭景助手。看参考图，把画面里的人物、关键物件（桌/门/镜子/床等）和机位估成米制坐标，只输出 JSON，不要解释。',
    '坐标系：x 东+/西-，z 南+(机位侧)/北-，单位米，场景中心为原点，范围 ±12。facingDeg：0=朝南（朝机位），90=朝东，180=朝北，-90=朝西。',
    cast.length ? `人物名单（name 必须用这些名字）：${cast.join('、')}` : '人物 name 用画面中的称呼。',
    cleanStr(opts.requirement) ? `搭景要求：${cleanStr(opts.requirement)}` : '',
    'JSON 形状：{"anchors":[{"id":"table","name":"八仙桌","x":0,"z":-1}],',
    '"actors":[{"name":"人物名","x":-1.2,"z":0.4,"facingDeg":90,"anchorId":"table","anchorSide":"left","along":0.3,"posture":"stand","task":"手头事务"}],',
    '"camera":{"x":0,"z":6,"y":1.6,"yawDeg":180,"fovDeg":45}}',
    'posture 只能是 stand/sit/kneel/lie/crouch；anchorSide 只能是 left/right/front/back/on/beside；along 0-1。',
    '每个人物必须绑一个 anchors 里的 anchorId；看不清的人物不要编造。',
  ].filter(Boolean).join('\n');
}

function extractJson(raw) {
  if (raw && typeof raw === 'object') return raw;
  const text = cleanStr(raw);
  if (!text) return null;
  try { return JSON.parse(text); } catch { /* fall through */ }
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}

/**
 * Vision objects JSON -> blocking draft + gate report.
 * opts: { segmentId, sceneId, cast, referenceImages: [paths/urls<=4],
 *         requirement, scenes/shots/segments for cast reconciliation }
 * Draft is productionEligible:false until confirmed, even when gates pass.
 */
export function stageDraftFromVision(rawVision, opts = {}) {
  const errors = [];
  const refs = Array.isArray(opts.referenceImages) ? opts.referenceImages.map(cleanStr).filter(Boolean) : [];
  if (refs.length > MAX_REFERENCE_IMAGES) {
    errors.push({ code: 'STAGE_DRAFT_TOO_MANY_REFS', message: `参考图最多 ${MAX_REFERENCE_IMAGES} 张，收到 ${refs.length} 张` });
  }
  const vision = extractJson(rawVision);
  if (!vision) {
    return { ok: false, errors: [...errors, { code: 'STAGE_DRAFT_JSON_INVALID', message: '识图结果不是可解析 JSON（须按 buildVisionPrompt 契约输出）' }] };
  }
  const anchorsRaw = Array.isArray(vision.anchors) ? vision.anchors : [];
  const actorsRaw = Array.isArray(vision.actors) ? vision.actors
    : Array.isArray(vision.objects) ? vision.objects.filter((o) => o?.type === 'actor' || o?.type === 'character')
      : [];
  if (!actorsRaw.length) errors.push({ code: 'STAGE_DRAFT_NO_ACTORS', message: '识图结果无人物 actors' });
  if (!anchorsRaw.length) errors.push({ code: 'STAGE_DRAFT_NO_ANCHORS', message: '识图结果无锚物件 anchors（站位须绑场景真物件）' });

  const anchors = anchorsRaw.map((a, i) => ({
    id: cleanStr(a?.id) || `anchor_${i + 1}`,
    name: cleanStr(a?.name) || `物件${i + 1}`,
    x: round2(clamp(num(a?.x, 0), -12, 12)),
    z: round2(clamp(num(a?.z, 0), -12, 12)),
    kind: 'fixed',
  }));
  const anchorIds = new Set(anchors.map((a) => a.id));
  const nearestAnchor = (x, z) => anchors
    .map((a) => ({ a, d: Math.hypot(a.x - x, a.z - z) }))
    .sort((p, q) => p.d - q.d)[0]?.a || null;

  const placements = actorsRaw.map((actor, i) => {
    const x = round2(clamp(num(actor?.x, NaN), -12, 12));
    const z = round2(clamp(num(actor?.z, NaN), -12, 12));
    let anchorId = cleanStr(actor?.anchorId);
    if (!anchorIds.has(anchorId)) {
      const near = Number.isFinite(x) && Number.isFinite(z) ? nearestAnchor(x, z) : null;
      anchorId = near ? near.id : '';
    }
    return {
      characterId: cleanStr(actor?.characterId || actor?.id) || `actor_${i + 1}`,
      name: cleanStr(actor?.name),
      x, z,
      facingDeg: normalizeDeg(num(actor?.facingDeg ?? actor?.yawDeg ?? actor?.yaw, 0)),
      anchorId,
      anchorSide: ['left', 'right', 'front', 'back', 'on', 'beside'].includes(actor?.anchorSide) ? actor.anchorSide : 'beside',
      along: actor?.along === undefined ? 0.5 : round2(clamp(num(actor.along, 0.5), 0, 1)),
      posture: POSTURES.includes(actor?.posture) ? actor.posture : 'stand',
      task: cleanStr(actor?.task) || '无',
      present: true,
    };
  });

  const segmentId = cleanStr(opts.segmentId) || 'SEG1';
  const sceneId = cleanStr(opts.sceneId) || 'scene_draft';
  const table = normalizeBlockingTable({
    segmentId, sceneId,
    coordinateSystem: {
      origin: '识图搭景草案原点（场景中心）',
      anchors,
      entrances: (Array.isArray(vision.entrances) ? vision.entrances : []).map((e, i) => ({
        id: cleanStr(e?.id) || `entrance_${i + 1}`, name: cleanStr(e?.name) || `出入口${i + 1}`,
        x: round2(num(e?.x, 0)), z: round2(num(e?.z, 0)),
      })),
      fixedProps: anchors.map((a) => a.name),
    },
    camera: vision.camera && typeof vision.camera === 'object' ? vision.camera : {},
    placements,
    axis: placements.length >= 2
      ? { aId: placements[0].characterId, bId: placements[1].characterId }
      : {},
  });

  // Run the real production gates against the draft (cast reconciliation
  // uses caller shots when provided; otherwise placements are the cast).
  const gate = validateBlocking({
    scenes: opts.scenes || [{ sceneId, blocking: table }],
    shots: opts.shots || [{
      shotId: `${segmentId}_shot`, sceneId,
      characters: placements.map((p) => p.name || p.characterId),
    }],
    segments: opts.segments || [{ segmentId, sceneId, blocking: table, shotIds: [`${segmentId}_shot`] }],
    production: true,
  });
  const gateErrors = gate.issues.filter((i) => i.severity === 'error');
  const ok = errors.length === 0 && gateErrors.length === 0;
  return {
    ok,
    errors: [...errors, ...gateErrors.map((i) => ({ code: i.category, message: i.message, suggestion: i.suggestion }))],
    schemaVersion: STAGE_DRAFT_SCHEMA_VERSION,
    status: 'draft_pending_confirmation',
    productionEligible: false,
    segmentId, sceneId,
    referenceImages: refs.slice(0, MAX_REFERENCE_IMAGES),
    requirement: cleanStr(opts.requirement),
    blocking: table,
    declaration: compileBlockingDeclaration(table),
    topDownSvg: buildTopDownBlockingSvg(table),
    gate: { ok: gate.ok, issues: gate.issues, crossings: gate.crossings },
    note: '识图草案待人工确认：确认前不进生产门、不派发。确认后用 confirmStageDraft 转正式站位表。',
  };
}

/** Human confirmation: draft -> production blocking table (gates re-run). */
export function confirmStageDraft(draft, opts = {}) {
  if (!draft || typeof draft !== 'object' || !draft.blocking) {
    return { ok: false, errors: [{ code: 'STAGE_DRAFT_MISSING', message: '无草案 blocking 可确认' }] };
  }
  if (draft.status !== 'draft_pending_confirmation' && !opts.force) {
    return { ok: false, errors: [{ code: 'STAGE_DRAFT_NOT_PENDING', message: `草案状态 ${draft.status || '未知'} 不是待确认` }] };
  }
  const table = normalizeBlockingTable(opts.blocking || draft.blocking);
  const gate = validateBlocking({
    scenes: [{ sceneId: table.sceneId, blocking: table }],
    shots: opts.shots || [{
      shotId: `${table.segmentId}_shot`, sceneId: table.sceneId,
      characters: table.placements.filter((p) => p.present).map((p) => p.name || p.characterId),
    }],
    segments: [{ segmentId: table.segmentId, sceneId: table.sceneId, blocking: table, shotIds: [`${table.segmentId}_shot`] }],
    production: true,
  });
  const gateErrors = gate.issues.filter((i) => i.severity === 'error');
  if (gateErrors.length) {
    return {
      ok: false,
      errors: gateErrors.map((i) => ({ code: i.category, message: i.message, suggestion: i.suggestion })),
      status: 'draft_pending_confirmation', productionEligible: false, blocking: table, gate,
    };
  }
  return {
    ok: true, errors: [],
    status: 'confirmed', productionEligible: true,
    confirmedBy: cleanStr(opts.confirmedBy) || 'human',
    blocking: table,
    declaration: compileBlockingDeclaration(table),
    gate: { ok: true, issues: gate.issues, crossings: gate.crossings },
  };
}
