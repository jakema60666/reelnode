/**
 * ReelNode Q2 — 3x3 Multicam Grid Protocol & Pure Geometry Core
 *
 * Original ReelNode implementation inspired by the 3x3 multicam storyboard
 * contact-sheet workflow concept (concept-only; zero copied code).
 *
 * Key invariants:
 * - Image generation engine is locked to Gemini (`getFixedEngine('image')` -> `nano-banana-3-web`)
 *   via existing P1 `executorProtocol.js` without modifying P1 mappings.
 * - Pure geometric 3x3 crop box calculation with optional `paddingRatio` inset to avoid grid lines.
 * - Idempotent full-grid backfill and single-cell first-frame binding.
 * - Single-cell regeneration strictly updates ONLY the target `cellIndex`; the other 8 cells
 *   remain bit-for-bit unchanged (same reference, hash, version, status, and history).
 * - Append-only immutable version history for both full grids and individual cells, with rollback.
 */

import { getFixedEngine } from './executorProtocol.js';

export const MULTICAM_GRID_COLS = 3;
export const MULTICAM_GRID_ROWS = 3;
export const MULTICAM_CELL_COUNT = MULTICAM_GRID_COLS * MULTICAM_GRID_ROWS;
export const DEFAULT_PADDING_RATIO = 0.02;
export const MAX_PADDING_RATIO = 0.2;

export const CAMERA_SLOTS = Object.freeze([
  Object.freeze({
    cellIndex: 0, row: 0, col: 0, id: 'cam_ws_establish',
    cameraLabel: '远景建立', shotSize: 'WS', angle: 'eye-level', movement: 'static',
    promptSuffix: 'wide establishing shot showing full environment layout and spatial blocking',
  }),
  Object.freeze({
    cellIndex: 1, row: 0, col: 1, id: 'cam_mls_front',
    cameraLabel: '中全景正面', shotSize: 'MLS', angle: 'eye-level', movement: 'slow push-in',
    promptSuffix: 'medium long shot from front, full body silhouette with foreground depth',
  }),
  Object.freeze({
    cellIndex: 2, row: 0, col: 2, id: 'cam_high_overview',
    cameraLabel: '高角度俯拍', shotSize: 'HIGH', angle: 'high-angle 45deg', movement: 'static',
    promptSuffix: 'high angle 45-degree overhead shot emphasizing geometry and tension',
  }),
  Object.freeze({
    cellIndex: 3, row: 1, col: 0, id: 'cam_ms_front',
    cameraLabel: '中景主镜', shotSize: 'MS', angle: 'eye-level', movement: 'dolly-in',
    promptSuffix: 'medium shot waist-up centered composition, clear gesture and costume detail',
  }),
  Object.freeze({
    cellIndex: 4, row: 1, col: 1, id: 'cam_cu_face',
    cameraLabel: '人物特写', shotSize: 'CU', angle: 'eye-level', movement: 'locked-off',
    promptSuffix: 'close-up portrait shot capturing micro-expression and rim lighting on eyes',
  }),
  Object.freeze({
    cellIndex: 5, row: 1, col: 2, id: 'cam_ots_reverse',
    cameraLabel: '过肩反打', shotSize: 'OTS', angle: 'over-the-shoulder', movement: 'handheld slight',
    promptSuffix: 'over-the-shoulder reverse shot with shallow depth of field and foreground bokeh',
  }),
  Object.freeze({
    cellIndex: 6, row: 2, col: 0, id: 'cam_low_hero',
    cameraLabel: '低角度仰拍', shotSize: 'LOW', angle: 'low-angle -30deg', movement: 'tilt-up',
    promptSuffix: 'dramatic low-angle upward shot giving commanding presence against skyline',
  }),
  Object.freeze({
    cellIndex: 7, row: 2, col: 1, id: 'cam_side_track',
    cameraLabel: '侧景跟拍', shotSize: 'SIDE', angle: 'profile 90deg', movement: 'tracking',
    promptSuffix: 'side profile tracking shot capturing forward motion and layered parallax',
  }),
  Object.freeze({
    cellIndex: 8, row: 2, col: 2, id: 'cam_insert_detail',
    cameraLabel: '细节插入', shotSize: 'INS', angle: 'macro close', movement: 'rack focus',
    promptSuffix: 'macro insert shot focusing on key prop, hand action, or environmental clue',
  }),
]);

export function getMulticamFixedEngine() {
  return getFixedEngine('image');
}

export function isValidCellIndex(cellIndex) {
  const n = Number(cellIndex);
  return Number.isInteger(n) && n >= 0 && n < MULTICAM_CELL_COUNT;
}

export function getCameraSlot(cellIndex) {
  const idx = Number(cellIndex);
  if (!isValidCellIndex(idx)) return null;
  return CAMERA_SLOTS[idx];
}

/**
 * Pure-JS deterministic 64-bit hex fingerprint (Node ESM + browser safe).
 */
export function computeMulticamHash(input, prefix = 'mc') {
  const raw = typeof input === 'string'
    ? input.trim().replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ')
    : JSON.stringify(input || {});
  let h1 = 0xdeadbeef ^ raw.length;
  let h2 = 0x41c6ce57 ^ raw.length;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${prefix}_${p1}${p2}`;
}

function round6(n) {
  return Math.round(n * 1_000_000) / 1_000_000;
}

/**
 * Pure geometric crop box calculator for a 3x3 multicam grid cell.
 * Applies optional `paddingRatio` inset on each side of the cell to avoid gridline residue.
 */
export function computeCellCropBox(cellIndex, options = {}) {
  if (!isValidCellIndex(cellIndex)) {
    throw new RangeError(`Invalid cellIndex: ${cellIndex} (expected integer 0..8)`);
  }
  const idx = Number(cellIndex);
  const row = Math.floor(idx / MULTICAM_GRID_COLS);
  const col = idx % MULTICAM_GRID_COLS;
  const rawPad = Number(options.paddingRatio ?? DEFAULT_PADDING_RATIO);
  const paddingRatio = Number.isFinite(rawPad)
    ? Math.max(0, Math.min(MAX_PADDING_RATIO, rawPad))
    : DEFAULT_PADDING_RATIO;

  const cellW = 1 / MULTICAM_GRID_COLS;
  const cellH = 1 / MULTICAM_GRID_ROWS;
  const padX = cellW * paddingRatio;
  const padY = cellH * paddingRatio;

  const x = round6(col * cellW + padX);
  const y = round6(row * cellH + padY);
  const w = round6(cellW - padX * 2);
  const h = round6(cellH - padY * 2);

  const normalized = { x, y, w, h };

  const imageWidth = Number(options.imageWidth || 0);
  const imageHeight = Number(options.imageHeight || 0);
  const pixelBox = (imageWidth > 0 && imageHeight > 0)
    ? {
        x: Math.round(x * imageWidth),
        y: Math.round(y * imageHeight),
        w: Math.round(w * imageWidth),
        h: Math.round(h * imageHeight),
        imageWidth,
        imageHeight,
      }
    : null;

  return {
    cellIndex: idx,
    row,
    col,
    paddingRatio: round6(paddingRatio),
    x,
    y,
    w,
    h,
    normalized,
    ...(pixelBox ? { pixelBox } : {}),
  };
}

export function buildAllCropBoxes(options = {}) {
  return CAMERA_SLOTS.map((slot) => computeCellCropBox(slot.cellIndex, options));
}

export function buildMulticamGridPrompt(shotSpec = {}, options = {}) {
  const shotTitle = String(shotSpec.title || shotSpec.shotTitle || shotSpec.shotId || '未命名分镜').trim();
  const basePrompt = String(shotSpec.prompt || shotSpec.visualPrompt || '').trim() || `Cinematic scene for ${shotTitle}`;
  const styleHint = String(options.styleHint || shotSpec.style || 'cinematic film lighting, consistent character and environment').trim();
  const slotLines = CAMERA_SLOTS.map((s) => `[${s.cellIndex + 1}] ${s.cameraLabel} (${s.shotSize}, ${s.angle}): ${s.promptSuffix}`);
  return [
    `3x3 multicam storyboard grid sheet, exact 3 columns by 3 rows, thin clean divider lines, same moment & consistent subject across all 9 panels.`,
    `Shot: ${shotTitle}`,
    `Base scene: ${basePrompt}`,
    `Style: ${styleHint}`,
    `Panels:`,
    ...slotLines,
  ].join('\n');
}

export function buildSingleCellPrompt(shotSpec = {}, cellIndex, options = {}) {
  const slot = getCameraSlot(cellIndex);
  if (!slot) throw new RangeError(`Invalid cellIndex: ${cellIndex}`);
  const shotTitle = String(shotSpec.title || shotSpec.shotTitle || shotSpec.shotId || '未命名分镜').trim();
  const basePrompt = String(shotSpec.prompt || shotSpec.visualPrompt || '').trim() || `Cinematic scene for ${shotTitle}`;
  const extraInstruction = String(options.instruction || options.note || '').trim();
  const lines = [
    `Single-panel multicam regeneration for panel #${slot.cellIndex + 1} (${slot.cameraLabel} / ${slot.shotSize}).`,
    `Camera angle: ${slot.angle}. Movement feel: ${slot.movement}.`,
    `Shot: ${shotTitle}`,
    `Base scene: ${basePrompt}`,
    `Composition directive: ${slot.promptSuffix}.`,
  ];
  if (extraInstruction) {
    lines.push(`Adjustment instruction: ${extraInstruction}`);
  }
  return lines.join('\n');
}

export function createEmptyMulticamState(projectId = 'default') {
  const engine = getMulticamFixedEngine();
  return {
    version: 1,
    projectId: String(projectId || 'default'),
    engine: engine.provider,
    engineId: engine.engineId,
    records: {},
    updatedAt: new Date().toISOString(),
  };
}

function createInitialCells(paddingRatio = DEFAULT_PADDING_RATIO) {
  return CAMERA_SLOTS.map((slot) => {
    const crop = computeCellCropBox(slot.cellIndex, { paddingRatio });
    return {
      cellIndex: slot.cellIndex,
      row: slot.row,
      col: slot.col,
      id: slot.id,
      cameraLabel: slot.cameraLabel,
      shotSize: slot.shotSize,
      angle: slot.angle,
      movement: slot.movement,
      promptSuffix: slot.promptSuffix,
      cropBox: crop.normalized,
      paddingRatio: crop.paddingRatio,
      currentVersion: 0,
      status: 'empty',
      imageUrl: '',
      promptHash: '',
      cellHash: '',
      source: 'none',
      updatedAt: '',
      history: [],
    };
  });
}

export function createMulticamRecord(shotSpec = {}, options = {}) {
  const engine = getMulticamFixedEngine();
  const shotId = String(shotSpec.shotId || options.shotId || '').trim();
  const paddingRatio = Number.isFinite(Number(options.paddingRatio))
    ? Math.max(0, Math.min(MAX_PADDING_RATIO, Number(options.paddingRatio)))
    : DEFAULT_PADDING_RATIO;
  const now = options.now || new Date().toISOString();
  return {
    shotId,
    shotTitle: String(shotSpec.shotTitle || shotSpec.title || shotId).trim(),
    basePrompt: String(shotSpec.basePrompt || shotSpec.prompt || '').trim(),
    engine: engine.provider,
    engineId: engine.engineId,
    paddingRatio,
    gridVersion: 0,
    status: 'empty',
    currentGridImageUrl: '',
    currentGridPromptHash: '',
    lastTask: null,
    gridHistory: [],
    cells: createInitialCells(paddingRatio),
    firstFrameBinding: null,
    appliedFirstFrameKeys: [],
    appliedGridKeys: [],
    appliedCellKeys: [],
    updatedAt: now,
  };
}

function makeId(prefix = 'mc') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Enqueue a full 3x3 multicam grid generation task using the fixed Gemini image engine.
 */
export function enqueueMulticamGridTask(state, payload = {}) {
  const shotId = String(payload.shotId || '').trim();
  if (!shotId) return { ok: false, error: 'MISSING_SHOT_ID' };

  const engine = getMulticamFixedEngine();
  const now = payload.now || new Date().toISOString();
  const baseState = state && typeof state === 'object' ? state : createEmptyMulticamState(payload.projectId);
  const existing = baseState.records?.[shotId]
    || createMulticamRecord({ shotId, title: payload.shotTitle || payload.title, prompt: payload.prompt }, { now, paddingRatio: payload.paddingRatio });

  const prompt = String(payload.compiledPrompt || buildMulticamGridPrompt({
    shotId,
    title: payload.shotTitle || existing.shotTitle,
    prompt: payload.prompt || existing.basePrompt,
    style: payload.styleHint,
  })).trim();
  const promptHash = computeMulticamHash(prompt, 'ph');
  const idempotencyKey = String(payload.idempotencyKey || `mcgrid:${shotId}:${promptHash}:${existing.gridVersion + 1}`).trim();

  const task = {
    taskId: makeId('task_mcgrid'),
    kind: 'multicam_grid_3x3',
    modality: 'image',
    provider: engine.provider,
    engineId: engine.engineId,
    engineLabel: engine.label,
    mode: engine.mode,
    requiresApiKey: engine.requiresApiKey,
    phase: 'queued',
    shotId,
    prompt,
    promptHash,
    idempotencyKey,
    createdAt: now,
  };

  const nextRecord = {
    ...existing,
    shotTitle: String(payload.shotTitle || existing.shotTitle || shotId).trim(),
    basePrompt: String(payload.prompt || existing.basePrompt || '').trim(),
    engine: engine.provider,
    engineId: engine.engineId,
    status: 'queued',
    lastTask: task,
    updatedAt: now,
  };

  const nextState = {
    ...baseState,
    engine: engine.provider,
    engineId: engine.engineId,
    records: {
      ...(baseState.records || {}),
      [shotId]: nextRecord,
    },
    updatedAt: now,
  };

  return { ok: true, state: nextState, record: nextRecord, task };
}

/**
 * Backfill a completed 3x3 multicam grid image (idempotent by `idempotencyKey`).
 * Appends immutable version entries to both `gridHistory` and every cell's `history`.
 */
export function applyMulticamGridBackfill(state, payload = {}) {
  const shotId = String(payload.shotId || '').trim();
  const gridImageUrl = String(payload.gridImageUrl || payload.imageUrl || '').trim();
  if (!shotId) return { ok: false, error: 'MISSING_SHOT_ID' };
  if (!gridImageUrl) return { ok: false, error: 'MISSING_IMAGE_URL' };

  const engine = getMulticamFixedEngine();
  const now = payload.now || new Date().toISOString();
  const baseState = state && typeof state === 'object' ? state : createEmptyMulticamState(payload.projectId);
  const existing = baseState.records?.[shotId]
    || createMulticamRecord({ shotId, title: payload.shotTitle || payload.title, prompt: payload.prompt }, { now, paddingRatio: payload.paddingRatio });

  const idempotencyKey = String(payload.idempotencyKey || '').trim();
  if (idempotencyKey && Array.isArray(existing.appliedGridKeys) && existing.appliedGridKeys.includes(idempotencyKey)) {
    return { ok: true, duplicate: true, idempotent: true, state: baseState, record: existing };
  }

  const nextGridVersion = Number(existing.gridVersion || 0) + 1;
  const promptHash = String(payload.promptHash || existing.lastTask?.promptHash || computeMulticamHash(`${shotId}:v${nextGridVersion}`, 'ph')).trim();
  const source = String(payload.source || 'gemini_grid_backfill').trim();
  const paddingRatio = Number.isFinite(Number(payload.paddingRatio))
    ? Math.max(0, Math.min(MAX_PADDING_RATIO, Number(payload.paddingRatio)))
    : (existing.paddingRatio ?? DEFAULT_PADDING_RATIO);
  const providedCellImages = Array.isArray(payload.cellImages) ? payload.cellImages : null;

  const nextCells = existing.cells.map((cell) => {
    const crop = computeCellCropBox(cell.cellIndex, { paddingRatio });
    const cellImageUrl = (providedCellImages && providedCellImages[cell.cellIndex])
      ? String(providedCellImages[cell.cellIndex]).trim()
      : gridImageUrl;
    const cellHash = computeMulticamHash({
      shotId,
      cellIndex: cell.cellIndex,
      imageUrl: cellImageUrl,
      cropBox: crop.normalized,
      promptHash,
      gridVersion: nextGridVersion,
    }, 'ch');
    const nextCellVersion = Number(cell.currentVersion || 0) + 1;
    const historyEntry = {
      version: nextCellVersion,
      gridVersion: nextGridVersion,
      createdAt: now,
      source,
      imageUrl: cellImageUrl,
      promptHash,
      cellHash,
      cropBox: crop.normalized,
      engine: engine.provider,
      engineId: engine.engineId,
    };
    return {
      ...cell,
      cropBox: crop.normalized,
      paddingRatio: crop.paddingRatio,
      currentVersion: nextCellVersion,
      status: 'ready',
      imageUrl: cellImageUrl,
      promptHash,
      cellHash,
      source,
      updatedAt: now,
      history: [...(cell.history || []), historyEntry],
    };
  });

  const gridEntry = {
    version: nextGridVersion,
    createdAt: now,
    source,
    imageUrl: gridImageUrl,
    promptHash,
    idempotencyKey: idempotencyKey || makeId('gk'),
    engine: engine.provider,
    engineId: engine.engineId,
    cellSnapshot: nextCells.map((c) => ({
      cellIndex: c.cellIndex,
      cellVersion: c.currentVersion,
      imageUrl: c.imageUrl,
      cellHash: c.cellHash,
      cropBox: c.cropBox,
    })),
  };

  const nextRecord = {
    ...existing,
    engine: engine.provider,
    engineId: engine.engineId,
    paddingRatio,
    gridVersion: nextGridVersion,
    status: 'ready',
    currentGridImageUrl: gridImageUrl,
    currentGridPromptHash: promptHash,
    gridHistory: [...(existing.gridHistory || []), gridEntry],
    cells: nextCells,
    appliedGridKeys: idempotencyKey
      ? [...(existing.appliedGridKeys || []), idempotencyKey]
      : (existing.appliedGridKeys || []),
    updatedAt: now,
  };

  const nextState = {
    ...baseState,
    engine: engine.provider,
    engineId: engine.engineId,
    records: {
      ...(baseState.records || {}),
      [shotId]: nextRecord,
    },
    updatedAt: now,
  };

  return { ok: true, duplicate: false, idempotent: Boolean(idempotencyKey), state: nextState, record: nextRecord, gridEntry };
}

/**
 * Build structured first-frame backfill payload binding a selected cell to its target shot.
 */
export function buildFirstFrameBackfillPayload(record, cellIndex, options = {}) {
  if (!record || !record.shotId) throw new Error('Invalid multicam record');
  if (!isValidCellIndex(cellIndex)) throw new RangeError(`Invalid cellIndex: ${cellIndex}`);
  const cell = record.cells[Number(cellIndex)];
  if (!cell) throw new Error(`Cell ${cellIndex} not found`);

  const engine = getMulticamFixedEngine();
  const cropBox = options.cropBox || cell.cropBox || computeCellCropBox(cellIndex, { paddingRatio: record.paddingRatio }).normalized;
  const boundAt = options.now || new Date().toISOString();
  const idempotencyKey = String(
    options.idempotencyKey
    || `ff:${record.shotId}:c${cell.cellIndex}:g${record.gridVersion}:v${cell.currentVersion}:${cell.cellHash || 'empty'}`
  ).trim();

  return {
    shotId: record.shotId,
    cellIndex: cell.cellIndex,
    cameraLabel: cell.cameraLabel,
    shotSize: cell.shotSize,
    angle: cell.angle,
    cropBox: { x: cropBox.x, y: cropBox.y, w: cropBox.w, h: cropBox.h },
    engine: engine.provider,
    engineId: engine.engineId,
    gridVersion: Number(record.gridVersion || 0),
    cellVersion: Number(cell.currentVersion || 0),
    imageUrl: cell.imageUrl || record.currentGridImageUrl || '',
    cellHash: cell.cellHash || '',
    idempotencyKey,
    boundAt,
  };
}

/**
 * Bind a selected cell as the shot's first frame (idempotent by `idempotencyKey`).
 */
export function selectCellAsFirstFrame(state, payload = {}) {
  const shotId = String(payload.shotId || '').trim();
  const cellIndex = Number(payload.cellIndex);
  if (!shotId) return { ok: false, error: 'MISSING_SHOT_ID' };
  if (!isValidCellIndex(cellIndex)) return { ok: false, error: 'INVALID_CELL_INDEX' };

  const baseState = state && typeof state === 'object' ? state : createEmptyMulticamState(payload.projectId);
  const existing = baseState.records?.[shotId];
  if (!existing) return { ok: false, error: 'SHOT_NOT_FOUND' };

  const cell = existing.cells[cellIndex];
  if (!cell || cell.status === 'empty') {
    return { ok: false, error: 'CELL_EMPTY' };
  }

  const binding = buildFirstFrameBackfillPayload(existing, cellIndex, {
    cropBox: payload.cropBox,
    idempotencyKey: payload.idempotencyKey,
    now: payload.now,
  });

  if (
    existing.firstFrameBinding
    && existing.firstFrameBinding.idempotencyKey === binding.idempotencyKey
  ) {
    return { ok: true, duplicate: true, idempotent: true, state: baseState, record: existing, binding: existing.firstFrameBinding };
  }

  if (Array.isArray(existing.appliedFirstFrameKeys) && existing.appliedFirstFrameKeys.includes(binding.idempotencyKey)) {
    return { ok: true, duplicate: true, idempotent: true, state: baseState, record: existing, binding: existing.firstFrameBinding || binding };
  }

  const now = binding.boundAt;
  const nextRecord = {
    ...existing,
    firstFrameBinding: binding,
    appliedFirstFrameKeys: [...(existing.appliedFirstFrameKeys || []), binding.idempotencyKey],
    updatedAt: now,
  };

  const nextState = {
    ...baseState,
    records: {
      ...(baseState.records || {}),
      [shotId]: nextRecord,
    },
    updatedAt: now,
  };

  return { ok: true, duplicate: false, idempotent: true, state: nextState, record: nextRecord, binding };
}

/**
 * Create a single-cell regeneration task (P1 fixed Gemini) without touching any other cell.
 */
export function enqueueSingleCellRegenTask(state, payload = {}) {
  const shotId = String(payload.shotId || '').trim();
  const cellIndex = Number(payload.cellIndex);
  if (!shotId) return { ok: false, error: 'MISSING_SHOT_ID' };
  if (!isValidCellIndex(cellIndex)) return { ok: false, error: 'INVALID_CELL_INDEX' };

  const baseState = state && typeof state === 'object' ? state : createEmptyMulticamState(payload.projectId);
  const existing = baseState.records?.[shotId];
  if (!existing) return { ok: false, error: 'SHOT_NOT_FOUND' };

  const engine = getMulticamFixedEngine();
  const now = payload.now || new Date().toISOString();
  const prompt = String(payload.compiledPrompt || buildSingleCellPrompt({
    shotId,
    title: existing.shotTitle,
    prompt: payload.prompt || existing.basePrompt,
  }, cellIndex, { instruction: payload.instruction || payload.note })).trim();
  const promptHash = computeMulticamHash(prompt, 'ph');
  const cell = existing.cells[cellIndex];
  const idempotencyKey = String(payload.idempotencyKey || `mccell:${shotId}:c${cellIndex}:v${cell.currentVersion + 1}:${promptHash}`).trim();

  const task = {
    taskId: makeId('task_mccell'),
    kind: 'multicam_cell_regen',
    modality: 'image',
    provider: engine.provider,
    engineId: engine.engineId,
    engineLabel: engine.label,
    mode: engine.mode,
    requiresApiKey: engine.requiresApiKey,
    phase: 'queued',
    shotId,
    cellIndex,
    cameraLabel: cell.cameraLabel,
    prompt,
    promptHash,
    idempotencyKey,
    createdAt: now,
  };

  return { ok: true, task };
}

/**
 * Regenerate and replace a SINGLE cell (`cellIndex`), keeping the other 8 cells
 * strictly untouched (same object reference, hash, version, imageUrl, and history).
 */
export function applySingleCellRegeneration(state, payload = {}) {
  const shotId = String(payload.shotId || '').trim();
  const cellIndex = Number(payload.cellIndex);
  const newImageUrl = String(payload.imageUrl || '').trim();
  if (!shotId) return { ok: false, error: 'MISSING_SHOT_ID' };
  if (!isValidCellIndex(cellIndex)) return { ok: false, error: 'INVALID_CELL_INDEX' };
  if (!newImageUrl) return { ok: false, error: 'MISSING_IMAGE_URL' };

  const baseState = state && typeof state === 'object' ? state : createEmptyMulticamState(payload.projectId);
  const existing = baseState.records?.[shotId];
  if (!existing) return { ok: false, error: 'SHOT_NOT_FOUND' };

  const idempotencyKey = String(payload.idempotencyKey || '').trim();
  if (idempotencyKey && Array.isArray(existing.appliedCellKeys) && existing.appliedCellKeys.includes(idempotencyKey)) {
    return { ok: true, duplicate: true, idempotent: true, state: baseState, record: existing, cell: existing.cells[cellIndex] };
  }

  const engine = getMulticamFixedEngine();
  const now = payload.now || new Date().toISOString();
  const targetCell = existing.cells[cellIndex];
  const nextCellVersion = Number(targetCell.currentVersion || 0) + 1;
  const promptHash = String(payload.promptHash || computeMulticamHash({
    shotId,
    cellIndex,
    instruction: payload.instruction || '',
    version: nextCellVersion,
  }, 'ph')).trim();
  const cellHash = computeMulticamHash({
    shotId,
    cellIndex,
    imageUrl: newImageUrl,
    cropBox: targetCell.cropBox,
    promptHash,
    cellVersion: nextCellVersion,
  }, 'ch');
  const source = String(payload.source || 'single_cell_regen').trim();

  const historyEntry = {
    version: nextCellVersion,
    gridVersion: Number(existing.gridVersion || 0),
    createdAt: now,
    source,
    imageUrl: newImageUrl,
    promptHash,
    cellHash,
    cropBox: targetCell.cropBox,
    engine: engine.provider,
    engineId: engine.engineId,
    ...(payload.instruction ? { instruction: String(payload.instruction).trim() } : {}),
  };

  const updatedCell = {
    ...targetCell,
    currentVersion: nextCellVersion,
    status: 'ready',
    imageUrl: newImageUrl,
    promptHash,
    cellHash,
    source,
    updatedAt: now,
    history: [...(targetCell.history || []), historyEntry],
  };

  // Preserve exact object references for all other 8 cells!
  const nextCells = existing.cells.slice();
  nextCells[cellIndex] = updatedCell;

  const taskResult = enqueueSingleCellRegenTask(baseState, {
    shotId,
    cellIndex,
    instruction: payload.instruction,
    prompt: payload.prompt,
    idempotencyKey: idempotencyKey || undefined,
    now,
  });

  const nextRecord = {
    ...existing,
    cells: nextCells,
    lastTask: taskResult.ok ? taskResult.task : existing.lastTask,
    appliedCellKeys: idempotencyKey
      ? [...(existing.appliedCellKeys || []), idempotencyKey]
      : (existing.appliedCellKeys || []),
    updatedAt: now,
  };

  const nextState = {
    ...baseState,
    records: {
      ...(baseState.records || {}),
      [shotId]: nextRecord,
    },
    updatedAt: now,
  };

  return {
    ok: true,
    duplicate: false,
    idempotent: Boolean(idempotencyKey),
    state: nextState,
    record: nextRecord,
    cell: updatedCell,
    task: taskResult.ok ? taskResult.task : null,
  };
}

/**
 * Roll back a single cell to any prior version in its immutable history.
 * Appends a new rollback history snapshot so no previous version is ever deleted.
 */
export function rollbackCellVersion(state, payload = {}) {
  const shotId = String(payload.shotId || '').trim();
  const cellIndex = Number(payload.cellIndex);
  const targetVersion = Number(payload.version ?? payload.targetVersion);
  if (!shotId) return { ok: false, error: 'MISSING_SHOT_ID' };
  if (!isValidCellIndex(cellIndex)) return { ok: false, error: 'INVALID_CELL_INDEX' };
  if (!Number.isInteger(targetVersion) || targetVersion < 1) return { ok: false, error: 'INVALID_TARGET_VERSION' };

  const baseState = state && typeof state === 'object' ? state : createEmptyMulticamState(payload.projectId);
  const existing = baseState.records?.[shotId];
  if (!existing) return { ok: false, error: 'SHOT_NOT_FOUND' };

  const targetCell = existing.cells[cellIndex];
  const found = (targetCell.history || []).find((h) => Number(h.version) === targetVersion);
  if (!found) return { ok: false, error: 'VERSION_NOT_FOUND' };

  const now = payload.now || new Date().toISOString();
  const nextCellVersion = Number(targetCell.currentVersion || 0) + 1;
  const rollbackEntry = {
    version: nextCellVersion,
    gridVersion: Number(found.gridVersion ?? existing.gridVersion ?? 0),
    createdAt: now,
    source: 'rollback',
    restoredFromVersion: targetVersion,
    imageUrl: found.imageUrl,
    promptHash: found.promptHash,
    cellHash: found.cellHash,
    cropBox: found.cropBox || targetCell.cropBox,
    engine: found.engine || getMulticamFixedEngine().provider,
    engineId: found.engineId || getMulticamFixedEngine().engineId,
  };

  const updatedCell = {
    ...targetCell,
    currentVersion: nextCellVersion,
    status: 'ready',
    imageUrl: found.imageUrl,
    promptHash: found.promptHash,
    cellHash: found.cellHash,
    cropBox: found.cropBox || targetCell.cropBox,
    source: 'rollback',
    updatedAt: now,
    history: [...(targetCell.history || []), rollbackEntry],
  };

  const nextCells = existing.cells.slice();
  nextCells[cellIndex] = updatedCell;

  const nextRecord = {
    ...existing,
    cells: nextCells,
    updatedAt: now,
  };

  const nextState = {
    ...baseState,
    records: {
      ...(baseState.records || {}),
      [shotId]: nextRecord,
    },
    updatedAt: now,
  };

  return {
    ok: true,
    state: nextState,
    record: nextRecord,
    cell: updatedCell,
    restoredFromVersion: targetVersion,
    entry: rollbackEntry,
  };
}

/**
 * Roll back the full 3x3 grid to any prior `gridVersion` in `record.gridHistory`.
 */
export function rollbackGridVersion(state, payload = {}) {
  const shotId = String(payload.shotId || '').trim();
  const targetVersion = Number(payload.version ?? payload.targetVersion ?? payload.gridVersion);
  if (!shotId) return { ok: false, error: 'MISSING_SHOT_ID' };
  if (!Number.isInteger(targetVersion) || targetVersion < 1) return { ok: false, error: 'INVALID_TARGET_VERSION' };

  const baseState = state && typeof state === 'object' ? state : createEmptyMulticamState(payload.projectId);
  const existing = baseState.records?.[shotId];
  if (!existing) return { ok: false, error: 'SHOT_NOT_FOUND' };

  const found = (existing.gridHistory || []).find((g) => Number(g.version) === targetVersion);
  if (!found) return { ok: false, error: 'GRID_VERSION_NOT_FOUND' };

  const now = payload.now || new Date().toISOString();
  const nextGridVersion = Number(existing.gridVersion || 0) + 1;
  const nextCells = existing.cells.map((cell) => {
    const snap = (found.cellSnapshot || []).find((s) => Number(s.cellIndex) === cell.cellIndex);
    const imgUrl = snap ? snap.imageUrl : found.imageUrl;
    const cropBox = snap ? snap.cropBox : cell.cropBox;
    const cellHash = snap ? snap.cellHash : computeMulticamHash({ shotId, cellIndex: cell.cellIndex, imageUrl: imgUrl, gridVersion: targetVersion }, 'ch');
    const nextCellVersion = Number(cell.currentVersion || 0) + 1;
    const entry = {
      version: nextCellVersion,
      gridVersion: nextGridVersion,
      createdAt: now,
      source: 'grid_rollback',
      restoredFromGridVersion: targetVersion,
      imageUrl: imgUrl,
      promptHash: found.promptHash,
      cellHash,
      cropBox,
      engine: found.engine || getMulticamFixedEngine().provider,
      engineId: found.engineId || getMulticamFixedEngine().engineId,
    };
    return {
      ...cell,
      currentVersion: nextCellVersion,
      status: 'ready',
      imageUrl: imgUrl,
      promptHash: found.promptHash,
      cellHash,
      cropBox,
      source: 'grid_rollback',
      updatedAt: now,
      history: [...(cell.history || []), entry],
    };
  });

  const gridEntry = {
    version: nextGridVersion,
    createdAt: now,
    source: 'grid_rollback',
    restoredFromGridVersion: targetVersion,
    imageUrl: found.imageUrl,
    promptHash: found.promptHash,
    idempotencyKey: makeId('grb'),
    engine: found.engine || getMulticamFixedEngine().provider,
    engineId: found.engineId || getMulticamFixedEngine().engineId,
    cellSnapshot: nextCells.map((c) => ({
      cellIndex: c.cellIndex,
      cellVersion: c.currentVersion,
      imageUrl: c.imageUrl,
      cellHash: c.cellHash,
      cropBox: c.cropBox,
    })),
  };

  const nextRecord = {
    ...existing,
    gridVersion: nextGridVersion,
    status: 'ready',
    currentGridImageUrl: found.imageUrl,
    currentGridPromptHash: found.promptHash,
    gridHistory: [...(existing.gridHistory || []), gridEntry],
    cells: nextCells,
    updatedAt: now,
  };

  const nextState = {
    ...baseState,
    records: {
      ...(baseState.records || {}),
      [shotId]: nextRecord,
    },
    updatedAt: now,
  };

  return { ok: true, state: nextState, record: nextRecord, restoredFromGridVersion: targetVersion, gridEntry };
}

export function summarizeMulticamState(state = {}) {
  const records = state && typeof state.records === 'object' && state.records ? Object.values(state.records) : [];
  let readyShots = 0;
  let boundFirstFrames = 0;
  let totalCellVersions = 0;
  for (const r of records) {
    if (r.status === 'ready') readyShots += 1;
    if (r.firstFrameBinding) boundFirstFrames += 1;
    if (Array.isArray(r.cells)) {
      for (const c of r.cells) totalCellVersions += (c.history ? c.history.length : 0);
    }
  }
  return {
    totalShots: records.length,
    readyShots,
    boundFirstFrames,
    totalCellVersions,
  };
}
