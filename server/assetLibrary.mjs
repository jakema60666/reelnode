import fs from 'node:fs';
import path from 'node:path';
import {
  ASSET_LIBRARY_CATEGORIES,
  validateAssetLibraryItem,
  findCanvasReferencesForLibraryItem,
} from '../src/core/yingceParity.js';

function libraryFilePath(dataDir) {
  return path.resolve(dataDir, 'asset-library.json');
}

function readLibraryItems(dataDir) {
  const file = libraryFilePath(dataDir);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

function writeLibraryItemsAtomic(dataDir, items) {
  const file = libraryFilePath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({
    version: '1.0',
    updatedAt: new Date().toISOString(),
    items,
  }, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, file);
}

export function listAssetLibrary(dataDir, category = '') {
  const all = readLibraryItems(dataDir);
  const cat = String(category || '').trim().toLowerCase();
  const items = cat ? all.filter((i) => i.category === cat) : all;
  return {
    ok: true,
    categories: ASSET_LIBRARY_CATEGORIES,
    items,
    counts: {
      all: all.length,
      character: all.filter((i) => i.category === 'character').length,
      scene: all.filter((i) => i.category === 'scene').length,
      style: all.filter((i) => i.category === 'style').length,
    },
  };
}

export function upsertAssetLibraryItem(dataDir, rawItem = {}) {
  const checked = validateAssetLibraryItem(rawItem);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };
  const items = readLibraryItems(dataDir);
  const idx = items.findIndex((i) => i.id === checked.item.id);
  if (idx >= 0) {
    checked.item.createdAt = items[idx].createdAt || checked.item.createdAt;
    items[idx] = checked.item;
  } else {
    items.unshift(checked.item);
  }
  writeLibraryItemsAtomic(dataDir, items);
  return { ok: true, status: idx >= 0 ? 200 : 201, item: checked.item, total: items.length };
}

export function removeAssetLibraryItem(dataDir, id, options = {}) {
  const targetId = String(id || '').trim();
  if (!targetId) return { ok: false, status: 400, error: 'Asset library item id is required' };
  const items = readLibraryItems(dataDir);
  const idx = items.findIndex((i) => i.id === targetId);
  if (idx < 0) return { ok: false, status: 404, error: `ASSET_NOT_FOUND:${targetId}` };
  const item = items[idx];
  const nodes = Array.isArray(options.nodes) ? options.nodes : [];
  const references = findCanvasReferencesForLibraryItem(item, nodes);
  if (references.length > 0 && !options.force) {
    return {
      ok: false,
      status: 409,
      warning: true,
      error: `资产「${item.title}」仍被画布中 ${references.length} 个节点引用`,
      references,
    };
  }
  items.splice(idx, 1);
  writeLibraryItemsAtomic(dataDir, items);
  return { ok: true, status: 200, removedId: targetId, references, remaining: items.length };
}
