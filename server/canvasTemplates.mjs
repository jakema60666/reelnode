/**
 * Canvas template store: templates.json under DATA_DIR (atomic write).
 * Saving the same template id bumps its version unless an explicit
 * higher version is supplied; instantiation is pure core logic.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  createCanvasTemplate, validateCanvasTemplate, instantiateCanvasTemplate,
} from '../src/core/canvasTemplates.js';

function storePath(dataDir) {
  return path.join(dataDir, 'canvas-templates.json');
}

function loadStore(dataDir) {
  const file = storePath(dataDir);
  if (!fs.existsSync(file)) return { templates: [] };
  const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
  return { templates: Array.isArray(parsed.templates) ? parsed.templates : [] };
}

function saveStore(dataDir, store) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = storePath(dataDir);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, file);
}

export function listCanvasTemplates(dataDir) {
  const store = loadStore(dataDir);
  return {
    ok: true,
    templates: store.templates.map((t) => ({
      id: t.id, name: t.name, version: t.version, schemaVersion: t.schemaVersion,
      aspectRatio: t.aspectRatio, scriptMode: t.scriptMode,
      storyboardMode: t.storyboardMode, stylePackId: t.stylePackId,
      castSlots: t.castSlots, nodeCount: t.nodes.length, edgeCount: t.edges.length,
    })),
  };
}

export function saveCanvasTemplate(dataDir, input = {}) {
  const built = createCanvasTemplate(input);
  if (!built.ok) {
    return { ok: false, status: 422, error: built.errors[0].code, errors: built.errors, message: built.errors.map((e) => e.message).join('；') };
  }
  const store = loadStore(dataDir);
  const existingIdx = store.templates.findIndex((t) => t.id === built.template.id);
  let version = built.template.version;
  if (existingIdx >= 0 && version <= store.templates[existingIdx].version) {
    version = store.templates[existingIdx].version + 1;
  }
  const template = { ...built.template, version };
  if (existingIdx >= 0) store.templates[existingIdx] = template;
  else store.templates.push(template);
  saveStore(dataDir, store);
  return { ok: true, template };
}

export function getCanvasTemplate(dataDir, templateId) {
  const store = loadStore(dataDir);
  return store.templates.find((t) => t.id === templateId) || null;
}

export function instantiateStoredTemplate(dataDir, input = {}) {
  const template = input.template && typeof input.template === 'object'
    ? input.template
    : getCanvasTemplate(dataDir, String(input.templateId || ''));
  if (!template) {
    return { ok: false, status: 404, error: 'TEMPLATE_NOT_FOUND', message: `模板不存在：${input.templateId || ''}` };
  }
  const check = validateCanvasTemplate(template);
  if (!check.ok) {
    return { ok: false, status: 422, error: check.errors[0].code, errors: check.errors, message: check.errors.map((e) => e.message).join('；') };
  }
  if (input.expectedVersion !== undefined && Number(input.expectedVersion) !== template.version) {
    return {
      ok: false, status: 409, error: 'TEMPLATE_VERSION_CONFLICT',
      message: `模板版本已变：期望 v${input.expectedVersion}，当前 v${template.version}，请刷新后重试`,
    };
  }
  const result = instantiateCanvasTemplate(template, input);
  if (!result.ok) {
    return { ok: false, status: 422, error: result.errors[0].code, errors: result.errors, message: result.errors.map((e) => e.message).join('；') };
  }
  return { ok: true, episode: result.episode, warnings: result.warnings };
}
