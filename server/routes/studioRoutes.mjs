/* Studio routes extracted from server/index.mjs (behavior unchanged):
   previs channel, canvas templates, sketch storyboard, multilingual dub.
   Returns true when a route handled the request. */
import fs from 'node:fs';
import path from 'node:path';
import { renderPrevisMp4, renderFramingPng } from '../previsRender.mjs';
import { framingReference, normalizePrevisPlan } from '../../src/core/previsStage.js';
import {
  listPrevisPresets, applyActionPreset, applyCameraPreset, applyFormationPreset, walkTo,
} from '../../src/core/previsPresets.js';
import { buildVisionPrompt, stageDraftFromVision, confirmStageDraft } from '../../src/core/stageDraftFromImage.js';
import { blockingToStage3d, stageEditsToBlocking } from '../../src/core/stage3dScene.js';
import { stageSceneToBlockingTable } from '../../src/core/blockingStage.js';

const DEFAULT_CAMERA_Y = 1.6;
const VALID_ANCHOR_SIDES = new Set(['left', 'right', 'front', 'back', 'on', 'beside']);

function finiteOrUndef(v) {
  if (v === undefined || v === null || v === '' || typeof v === 'boolean') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function positionComponent(item, axis, idx) {
  const direct = finiteOrUndef(item?.[axis]);
  if (direct !== undefined) return direct;
  const pos = item?.position;
  if (Array.isArray(pos)) return finiteOrUndef(pos[idx]);
  if (pos && typeof pos === 'object') return finiteOrUndef(pos[axis]);
  return undefined;
}

function normalizeStageBlockingInput(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  let source = raw;
  if (Array.isArray(raw.entities) && !Array.isArray(raw.placements)) {
    const entityPresent = new Map();
    const entities = raw.entities.map((e) => {
      if (!e || typeof e !== 'object') return e;
      if (e.type === 'character' && e.id) {
        const p = typeof e.present === 'boolean'
          ? e.present
          : !(e.hidden === true || e.visible === false);
        entityPresent.set(String(e.id), p);
      }
      if (e.type === 'camera' && finiteOrUndef(e.y) === undefined) {
        return { ...e, y: DEFAULT_CAMERA_Y };
      }
      return e;
    });
    const converted = stageSceneToBlockingTable({ ...raw, entities });
    source = {
      ...converted,
      ...(raw.scene && typeof raw.scene === 'object' ? { scene: raw.scene } : {}),
      coordinateSystem: {
        ...converted.coordinateSystem,
        entrances: Array.isArray(raw.coordinateSystem?.entrances)
          ? raw.coordinateSystem.entrances
          : (Array.isArray(raw.entrances) ? raw.entrances : converted.coordinateSystem.entrances),
      },
      placements: converted.placements.map((p) => ({
        ...p,
        present: entityPresent.has(p.characterId) ? entityPresent.get(p.characterId) : true,
      })),
    };
  }

  const rawCs = source.coordinateSystem && typeof source.coordinateSystem === 'object' ? source.coordinateSystem : {};
  const rawAnchors = Array.isArray(rawCs.anchors)
    ? rawCs.anchors
    : (Array.isArray(source.anchors) ? source.anchors : []);
  const anchors = rawAnchors.map((a, i) => {
    const anc = a && typeof a === 'object' ? a : {};
    const ax = positionComponent(anc, 'x', 0);
    const az = positionComponent(anc, 'z', 2);
    return {
      ...anc,
      id: typeof anc.id === 'string' && anc.id.trim() ? anc.id.trim() : `anchor_${i + 1}`,
      name: typeof anc.name === 'string' && anc.name.trim() ? anc.name.trim() : `锚点${i + 1}`,
      x: ax !== undefined ? ax : 0,
      z: az !== undefined ? az : 0,
      kind: typeof anc.kind === 'string' && anc.kind.trim() ? anc.kind.trim() : 'fixed',
    };
  });

  const rawEntrances = Array.isArray(rawCs.entrances)
    ? rawCs.entrances
    : (Array.isArray(source.entrances) ? source.entrances : []);
  const entrances = rawEntrances.map((e, i) => {
    const ent = e && typeof e === 'object' ? e : {};
    const ex = positionComponent(ent, 'x', 0);
    const ez = positionComponent(ent, 'z', 2);
    return {
      ...ent,
      id: typeof ent.id === 'string' && ent.id.trim() ? ent.id.trim() : `entrance_${i + 1}`,
      name: typeof ent.name === 'string' && ent.name.trim() ? ent.name.trim() : `出入口${i + 1}`,
      x: ex !== undefined ? ex : 0,
      z: ez !== undefined ? ez : 0,
    };
  });

  const rawCam = source.camera && typeof source.camera === 'object' ? source.camera : {};
  const camX = positionComponent(rawCam, 'x', 0);
  const camY = positionComponent(rawCam, 'y', 1);
  const camZ = positionComponent(rawCam, 'z', 2);
  const camera = {
    ...rawCam,
    x: camX !== undefined ? camX : 0,
    y: camY !== undefined ? camY : DEFAULT_CAMERA_Y,
    z: camZ !== undefined ? camZ : 6,
  };

  const placements = (Array.isArray(source.placements) ? source.placements : []).map((p) => {
    const pl = p && typeof p === 'object' ? p : {};
    const anchorFromAlias = typeof pl.anchor === 'string'
      ? pl.anchor.trim()
      : (pl.anchor && typeof pl.anchor === 'object' && typeof pl.anchor.id === 'string' ? pl.anchor.id.trim() : '');
    const anchorId = typeof pl.anchorId === 'string' && pl.anchorId.trim()
      ? pl.anchorId.trim()
      : anchorFromAlias;
    const rawSide = typeof pl.anchorSide === 'string' ? pl.anchorSide.trim() : '';
    const anchorSide = VALID_ANCHOR_SIDES.has(rawSide)
      ? rawSide
      : (anchorId ? 'beside' : '');
    const along = finiteOrUndef(pl.along);
    const present = typeof pl.present === 'boolean'
      ? pl.present
      : !(pl.hidden === true || pl.visible === false);
    const px = positionComponent(pl, 'x', 0);
    const pz = positionComponent(pl, 'z', 2);
    const out = {
      ...pl,
      anchorId,
      anchorSide,
      along: along !== undefined ? along : null,
      present,
    };
    if (px !== undefined) out.x = px;
    if (pz !== undefined) out.z = pz;
    return out;
  });

  return {
    ...source,
    coordinateSystem: {
      ...rawCs,
      anchors,
      entrances,
    },
    camera,
    placements,
  };
}

function sanitizeCameraEdit(rawEdit) {
  if (!rawEdit || typeof rawEdit !== 'object' || Array.isArray(rawEdit)) return null;
  const out = { ...rawEdit };
  for (const key of ['x', 'y', 'z', 'yawDeg', 'fovDeg']) {
    if (Object.prototype.hasOwnProperty.call(out, key)) {
      const n = finiteOrUndef(out[key]);
      if (n === undefined) delete out[key];
      else out[key] = n;
    }
  }
  return out;
}
import {
  listCanvasTemplates, saveCanvasTemplate, instantiateStoredTemplate,
} from '../canvasTemplates.mjs';
import { compileSketchStoryboard, renderSketchStoryboardSvg } from '../../src/core/storyboardSheet.js';
import { normalizeDubTracks, buildSrt, compileDubDispatch } from '../../src/core/multilingualDub.js';

export async function handleStudioRoutes(ctx) {
  const { req, res, url, config, readJsonBody, assertSafeSegment } = ctx;
  const sendJson = (...args) => { ctx.sendJson(...args); return true; };
  // Previs channel: framing-shot composition + previs video render.
  // Body: { projectId, blocking, durationSec, fps, walkKeyframes, cameraKeyframes }
  if (url.pathname === '/api/previs/framing' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!body.blocking || typeof body.blocking !== 'object') {
        return sendJson(res, 422, { ok: false, error: 'PREVIS_BLOCKING_REQUIRED', message: '取景构图需要站位表 blocking' });
      }
      const framing = framingReference(body.blocking, { framingSlot: 1 });
      return sendJson(res, 200, {
        ok: true, id: framing.id, name: framing.name,
        mimeType: framing.mimeType, dataUri: framing.dataUri,
        composition: framing.composition, declaration: framing.declaration,
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/previs/render' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const projectId = String(body.projectId || 'default');
      const projCheck = assertSafeSegment(projectId, 'projectId');
      if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
      if (!body.blocking || typeof body.blocking !== 'object') {
        return sendJson(res, 422, { ok: false, error: 'PREVIS_BLOCKING_REQUIRED', message: '预演渲染需要站位表 blocking' });
      }
      const segRaw = String(body.segmentId || body.blocking.segmentId || 'SEG1');
      const segCheck = assertSafeSegment(segRaw, 'segmentId');
      if (!segCheck.ok) return sendJson(res, 400, { ok: false, error: segCheck.error });
      const plan = normalizePrevisPlan(body.blocking, body);
      if (!plan.ok) {
        return sendJson(res, 422, { ok: false, error: 'PREVIS_PLAN_INVALID', errors: plan.errors, message: plan.errors.map((e) => e.message).join('；') });
      }
      const outDir = path.join(config.dataDir, 'projects', projCheck.value, 'previs');
      const mp4Path = path.join(outDir, `${segCheck.value}-previs.mp4`);
      const pngPath = path.join(outDir, `${segCheck.value}-framing.png`);
      const rendered = await renderPrevisMp4(body.blocking, { ...body, outPath: mp4Path });
      const framingPng = await renderFramingPng(body.blocking, { ...body, outPath: pngPath });
      const framing = framingReference(body.blocking, { framingSlot: 1 });
      return sendJson(res, 200, {
        ok: true,
        previsVideo: {
          path: mp4Path, bytes: rendered.bytes, durationSec: rendered.durationSec,
          fps: rendered.fps, frameCount: rendered.frameCount,
          width: rendered.width, height: rendered.height,
          probeDurationSec: rendered.probeDurationSec, codec: rendered.codec,
        },
        framing: {
          pngPath, bytes: framingPng.bytes, id: framing.id,
          composition: framing.composition, declaration: framing.declaration,
        },
        plan: rendered.plan,
      });
    } catch (err) {
      return sendJson(res, err.code === 'PREVIS_PLAN_INVALID' ? 422 : 400,
        { ok: false, error: err.code || err.message, message: err.message, errors: err.errors || undefined });
    }
  }

  // Previs P1: preset library (action/camera/formation), walkTo,
  // image-to-staging draft, true 3D stage spec + drag writeback.
  if (url.pathname === '/api/previs/presets' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, ...listPrevisPresets() });
  }

  if (url.pathname === '/api/previs/apply-preset' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!body.blocking || typeof body.blocking !== 'object') {
        return sendJson(res, 422, { ok: false, error: 'PREVIS_BLOCKING_REQUIRED', message: '预设应用需要站位表 blocking' });
      }
      const kind = String(body.kind || '');
      const result = kind === 'action' ? applyActionPreset(body.blocking, body)
        : kind === 'camera' ? applyCameraPreset(body.blocking, body)
          : kind === 'formation' ? applyFormationPreset(body.blocking, body)
            : kind === 'walkto' ? walkTo(body.blocking, body)
              : { ok: false, errors: [{ code: 'PRESET_KIND_UNKNOWN', message: 'kind 须为 action/camera/formation/walkto' }] };
      if (!result.ok) {
        return sendJson(res, 422, { ok: false, error: result.errors[0]?.code || 'PRESET_INVALID', errors: result.errors, message: result.errors.map((e) => e.message).join('；') });
      }
      return sendJson(res, 200, { ok: true, kind, ...result });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/previs/stage-draft' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (body.vision === undefined && body.visionJson === undefined) {
        // No vision result yet: hand back the exact prompt contract for
        // the caller's vision model (<=4 reference images).
        return sendJson(res, 200, {
          ok: true, status: 'awaiting_vision',
          prompt: buildVisionPrompt(body),
          maxReferenceImages: 4,
          message: '把参考图（≤4张）与 prompt 交视觉模型，结果 JSON 回传本接口 vision 字段出草案',
        });
      }
      const draft = stageDraftFromVision(body.vision ?? body.visionJson, body);
      if (!draft.blocking) {
        return sendJson(res, 422, { ok: false, error: draft.errors[0]?.code || 'STAGE_DRAFT_INVALID', errors: draft.errors, message: draft.errors.map((e) => e.message).join('；') });
      }
      return sendJson(res, draft.ok ? 200 : 422, { ...draft, topDownSvg: undefined });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/previs/stage-draft/confirm' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = confirmStageDraft(body.draft || body, body);
      if (!result.ok) {
        return sendJson(res, 422, { ok: false, error: result.errors[0]?.code || 'STAGE_DRAFT_CONFIRM_FAILED', errors: result.errors, message: result.errors.map((e) => e.message).join('；'), status: result.status, productionEligible: false });
      }
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/previs/stage3d' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!body.blocking || typeof body.blocking !== 'object') {
        return sendJson(res, 422, { ok: false, error: 'PREVIS_BLOCKING_REQUIRED', message: '3D 台需要站位表 blocking' });
      }
      const normalizedInput = normalizeStageBlockingInput(body.blocking);
      const hasEdits = Array.isArray(body.edits)
        || (body.cameraEdit && typeof body.cameraEdit === 'object')
        || (body.sceneEdit && typeof body.sceneEdit === 'object');
      if (hasEdits) {
        const cameraEdit = sanitizeCameraEdit(body.cameraEdit);
        const sceneEdit = body.sceneEdit && typeof body.sceneEdit === 'object' ? body.sceneEdit : null;
        const blocking = stageEditsToBlocking(
          normalizedInput,
          Array.isArray(body.edits) ? body.edits : [],
          cameraEdit,
          sceneEdit,
        );
        return sendJson(res, 200, { ok: true, blocking, stage3d: blockingToStage3d(blocking, body) });
      }
      return sendJson(res, 200, { ok: true, stage3d: blockingToStage3d(normalizedInput, body) });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Canvas templates: save skeleton, instantiate per episode with
  // fresh cast / style pack / voice bindings (version-checked).
  if (url.pathname === '/api/templates' && req.method === 'GET') {
    try { return sendJson(res, 200, listCanvasTemplates(config.dataDir)); }
    catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  if (url.pathname === '/api/templates' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = saveCanvasTemplate(config.dataDir, body);
      return sendJson(res, result.ok ? 200 : (result.status || 422), result);
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  if (url.pathname === '/api/templates/instantiate' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const result = instantiateStoredTemplate(config.dataDir, body);
      return sendJson(res, result.ok ? 200 : (result.status || 422), result);
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }

  // Sketch storyboard （素描五色标注）: compile + deterministic SVG page.
  if (url.pathname === '/api/storyboard/sketch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const compiled = compileSketchStoryboard({
        shots: body.shots || body.storyboardShots || [],
        references: Array.isArray(body.references) ? body.references : [],
        aspect: body.aspect || '16:9',
      });
      if (!compiled.ok) {
        return sendJson(res, 422, { ok: false, error: compiled.error, message: compiled.message });
      }
      const pageIndex = Math.min(
        Math.max(0, Math.floor(Number(body.pageIndex) || 0)), compiled.pageCount - 1,
      );
      const page = compiled.pages[pageIndex];
      const svg = renderSketchStoryboardSvg(page, {
        width: Math.min(2736, Math.max(800, Number(body.width) || 1600)),
        height: Math.min(2048, Math.max(450, Number(body.height) || 900)),
        title: String(body.title || ''),
      });
      let svgPath = null;
      if (body.projectId) {
        const projCheck = assertSafeSegment(String(body.projectId), 'projectId');
        if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
        const segCheck = assertSafeSegment(String(body.segmentId || 'SEG1'), 'segmentId');
        if (!segCheck.ok) return sendJson(res, 400, { ok: false, error: segCheck.error });
        const outDir = path.join(config.dataDir, 'projects', projCheck.value, 'storyboard');
        fs.mkdirSync(outDir, { recursive: true });
        svgPath = path.join(outDir, `${segCheck.value}-sketch-storyboard.svg`);
        fs.writeFileSync(svgPath, svg);
      }
      return sendJson(res, 200, {
        ok: true, variant: 'sketch', pageIndex, pageCount: compiled.pageCount,
        cellCount: page.cellCount, cells: page.cells, legend: page.legend,
        prompt: page.prompt, svg, svgPath,
        svgDataUri: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf-8').toString('base64')}`,
      });
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }

  // Multilingual dub tracks + per-language SRT export.
  if (url.pathname === '/api/dub/tracks' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const dub = normalizeDubTracks(body);
      return sendJson(res, dub.ok ? 200 : 422, dub);
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  if (url.pathname === '/api/dub/srt' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const dub = normalizeDubTracks(body);
      if (!dub.ok) return sendJson(res, 422, dub);
      const language = String(body.language || dub.languages[0] || dub.sourceLanguage);
      const built = buildSrt(dub, language, {
        speakerPrefix: body.speakerPrefix !== false,
        fallbackToSource: body.fallbackToSource === true,
      });
      let srtPath = null;
      if (body.projectId) {
        const projCheck = assertSafeSegment(String(body.projectId), 'projectId');
        if (!projCheck.ok) return sendJson(res, 400, { ok: false, error: projCheck.error });
        const langCheck = assertSafeSegment(language, 'language');
        if (!langCheck.ok) return sendJson(res, 400, { ok: false, error: langCheck.error });
        const outDir = path.join(config.dataDir, 'projects', projCheck.value, 'dub');
        fs.mkdirSync(outDir, { recursive: true });
        srtPath = path.join(outDir, `${langCheck.value}.srt`);
        fs.writeFileSync(srtPath, built.srt);
      }
      return sendJson(res, 200, { ok: true, ...built, srtPath, warnings: dub.warnings });
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  if (url.pathname === '/api/dub/dispatch' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const dub = normalizeDubTracks(body);
      if (!dub.ok) return sendJson(res, 422, dub);
      const result = compileDubDispatch(dub, String(body.lineId || ''), String(body.language || ''));
      return sendJson(res, result.ok ? 200 : 422, result);
    } catch (err) { return sendJson(res, 400, { ok: false, error: err.message }); }
  }
  return false;
}
