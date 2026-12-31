/**
 * 全局资产链接作用域 fs 层：data/asset-links.json。
 * 同一角色/场景/声线/道具/画风资产挂多项目多集；资产更新 revision+1 后，
 * 沿链接把各项目画布中链接节点及其下游标 stale（不自动重跑）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJsonStrictSync, writeJsonAtomicSync, assertSafeSegment } from './securityR2.mjs';
import {
  normalizeAssetStore, createAsset, updateAsset, deleteAsset,
  linkAsset, unlinkAsset, assetsForProject, linksForAsset, markLinkedNodesStale,
} from '../src/core/assetLinks.js';
import { isValidProjectId } from '../src/core/projectCenter.js';

export const ASSET_LINKS_FILENAME = 'asset-links.json';

function fail(status, code, message) { return { ok: false, status, code, error: code, message }; }
function storePath(dataDir) { return path.join(dataDir, ASSET_LINKS_FILENAME); }

export function loadAssetStore(dataDir) {
  const file = storePath(dataDir);
  if (!fs.existsSync(file)) return normalizeAssetStore(null);
  return normalizeAssetStore(readJsonStrictSync(file));
}

function saveAssetStore(dataDir, store) {
  fs.mkdirSync(dataDir, { recursive: true });
  writeJsonAtomicSync(storePath(dataDir), normalizeAssetStore(store));
}

function wrap(result, extra = {}) {
  if (!result.ok) return fail(result.status || 422, result.error || 'ASSET_LINK_INVALID', result.message || result.error || '资产链接无效');
  return { ...result, ...extra };
}

export function listAssets(dataDir, opts = {}) {
  const store = loadAssetStore(dataDir);
  if (opts.projectId) return { ok: true, items: assetsForProject(store, opts.projectId), assets: store.assets, links: store.links };
  return { ok: true, assets: store.assets, links: store.links };
}

export function createLinkedAsset(dataDir, input = {}) {
  const result = createAsset(loadAssetStore(dataDir), input || {});
  if (!result.ok) return wrap(result);
  saveAssetStore(dataDir, result.store);
  return { ok: true, asset: result.asset };
}

export function deleteLinkedAsset(dataDir, id) {
  const result = deleteAsset(loadAssetStore(dataDir), id);
  if (!result.ok) return wrap(result);
  saveAssetStore(dataDir, result.store);
  return { ok: true, asset: result.asset, removedLinks: result.removedLinks };
}

export function linkProjectAsset(dataDir, input = {}) {
  const projectId = typeof input?.projectId === 'string' ? input.projectId : '';
  const seg = assertSafeSegment(projectId);
  if (!seg.ok || seg.value !== projectId || !isValidProjectId(projectId)) {
    return fail(400, 'PROJECT_ID_INVALID', `无效项目 ID：${projectId.slice(0, 80)}`);
  }
  const result = linkAsset(loadAssetStore(dataDir), input || {});
  if (!result.ok) return wrap(result);
  saveAssetStore(dataDir, result.store);
  return { ok: true, link: result.link || input, links: linksForAsset(result.store, input.assetId) };
}

export function unlinkProjectAsset(dataDir, input = {}) {
  const result = unlinkAsset(loadAssetStore(dataDir), input || {});
  if (!result.ok) return wrap(result);
  saveAssetStore(dataDir, result.store);
  return { ok: true, removed: result.removed ?? true };
}

/**
 * 更新资产并联动 stale：逐个受影响项目读画布、标链接节点+下游、原子写回。
 * 画布损坏/缺失的项目记入 skipped，不阻断其他项目。
 */
export function updateLinkedAsset(dataDir, id, patch = {}) {
  const result = updateAsset(loadAssetStore(dataDir), id, patch || {});
  if (!result.ok) return wrap(result);
  saveAssetStore(dataDir, result.store);
  const staleByProject = {};
  const skipped = [];
  const projectIds = [...new Set((result.links || []).map((l) => l.projectId))];
  for (const projectId of projectIds) {
    const seg = assertSafeSegment(projectId);
    if (!seg.ok || seg.value !== projectId || !isValidProjectId(projectId)) { skipped.push({ projectId, reason: 'invalid_id' }); continue; }
    const file = path.join(dataDir, 'projects', projectId, 'project.json');
    if (!fs.existsSync(file)) { skipped.push({ projectId, reason: 'canvas_missing' }); continue; }
    let canvas;
    try { canvas = readJsonStrictSync(file); } catch { skipped.push({ projectId, reason: 'canvas_corrupt' }); continue; }
    const marked = markLinkedNodesStale(canvas.nodes || [], canvas.edges || [], result.store, id, { projectId });
    if (marked.staleNodeIds.length) {
      writeJsonAtomicSync(file, { ...canvas, nodes: marked.nodes });
    }
    staleByProject[projectId] = marked.staleNodeIds;
  }
  return { ok: true, asset: result.asset, links: result.links, staleByProject, skipped };
}
