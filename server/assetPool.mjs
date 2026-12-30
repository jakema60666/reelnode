import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertSafeSegment, checkSymlinkEscape, readJsonStrictSync, resolveSafeMediaRealpath } from './securityR2.mjs';
import { loadProductionState } from './productionGuards.mjs';

const VALID_KINDS = new Set(['image', 'video', 'audio', 'frame', 'subtitle']);

function cleanStr(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

function slugLabel(raw, fallback = 'clip') {
  const s = String(raw ?? '')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return s || fallback;
}

function pad(n, width) {
  return String(Math.max(0, Math.floor(Number(n) || 0))).padStart(width, '0');
}

function assetsFileFor(dataDir, projectId) {
  const pCheck = assertSafeSegment(String(projectId || ''));
  if (!pCheck.ok) return { ok: false, error: pCheck.error };
  const filePath = path.resolve(dataDir, 'projects', pCheck.value, 'assets.json');
  return { ok: true, projectId: pCheck.value, filePath };
}

export function loadAssetsState(dataDir, projectId = 'default') {
  const loc = assetsFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, error: loc.error };
  const empty = {
    version: '1.0.0',
    projectId: loc.projectId,
    revision: 0,
    assets: {},
    updatedAt: null,
  };
  if (!fs.existsSync(loc.filePath)) {
    return { ok: true, projectId: loc.projectId, state: empty };
  }
  try {
    const parsed = readJsonStrictSync(loc.filePath);
    return {
      ok: true,
      projectId: loc.projectId,
      state: {
        version: parsed.version || '1.0.0',
        projectId: loc.projectId,
        revision: Number.isInteger(parsed.revision) ? parsed.revision : 0,
        assets: parsed.assets && typeof parsed.assets === 'object' ? parsed.assets : {},
        updatedAt: parsed.updatedAt || null,
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: err.statusCode || 500,
      code: err.code || 'CORRUPT_JSON',
      projectId: loc.projectId,
      error: err.message,
      backupPath: err.backupPath,
    };
  }
}

export function saveAssetsState(dataDir, projectId, state) {
  const loc = assetsFileFor(dataDir, projectId);
  if (!loc.ok) return { ok: false, error: loc.error };
  fs.mkdirSync(path.dirname(loc.filePath), { recursive: true });
  const tmp = `${loc.filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    version: '1.0.0',
    projectId: loc.projectId,
    revision: Number.isInteger(state?.revision) ? state.revision : 0,
    assets: state?.assets || {},
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
  fs.renameSync(tmp, loc.filePath);
  return { ok: true, projectId: loc.projectId, path: loc.filePath, state: payload };
}

function checkExpectedRevision(currentRevision, expectedRevision) {
  if (expectedRevision === undefined || expectedRevision === null || expectedRevision === '') {
    return { ok: true };
  }
  const expected = Number(expectedRevision);
  if (!Number.isInteger(expected) || expected !== currentRevision) {
    return {
      ok: false,
      status: 409,
      error: 'REVISION_CONFLICT',
      currentRevision,
      expectedRevision,
    };
  }
  return { ok: true };
}

/**
 * Registers a reusable asset in the shared project asset pool with optimistic revision check.
 */
export function registerAsset(dataDir, projectId, asset = {}, opts = {}) {
  const loaded = loadAssetsState(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: loaded.status || 400, code: loaded.code, error: loaded.error, backupPath: loaded.backupPath };

  const expectedRev = opts.expectedRevision ?? asset.expectedRevision;
  const revCheck = checkExpectedRevision(loaded.state.revision, expectedRev);
  if (!revCheck.ok) return revCheck;

  const rawId = cleanStr(asset.id || `asset_${loaded.state.revision + 1}`);
  const idCheck = assertSafeSegment(rawId);
  if (!idCheck.ok) return { ok: false, status: 400, error: `INVALID_ASSET_ID:${idCheck.error}` };

  const kind = cleanStr(asset.kind || 'image').toLowerCase();
  if (!VALID_KINDS.has(kind)) {
    return { ok: false, status: 400, error: `INVALID_ASSET_KIND:${kind}` };
  }

  let sha256 = cleanStr(asset.sha256);
  const rawPath = cleanStr(asset.path);
  if (rawPath && !sha256) {
    const normalizedRel = rawPath.replace(/^media[\\/]/, '');
    const safeCheck = resolveSafeMediaRealpath(dataDir, loaded.projectId, normalizedRel);
    if (safeCheck.ok && fs.existsSync(safeCheck.path) && fs.statSync(safeCheck.path).isFile()) {
      const buf = fs.readFileSync(safeCheck.path);
      if (buf.length > 0) {
        sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      }
    }
  }

  const existing = loaded.state.assets[idCheck.value];
  const usedBy = existing && Array.isArray(existing.usedBy) ? [...existing.usedBy] : [];
  const tags = Array.isArray(asset.tags)
    ? [...new Set(asset.tags.map(cleanStr).filter(Boolean))]
    : [];

  const record = {
    id: idCheck.value,
    kind,
    label: cleanStr(asset.label || idCheck.value),
    sceneId: cleanStr(asset.sceneId || ''),
    shotId: cleanStr(asset.shotId || ''),
    shotOrder: Number.isFinite(Number(asset.shotOrder)) ? Number(asset.shotOrder) : null,
    path: rawPath,
    sha256,
    tags,
    usedBy,
    refCount: usedBy.length,
    protected: usedBy.length > 0 || Boolean(asset.protected),
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  loaded.state.assets[record.id] = record;
  loaded.state.revision += 1;
  const saved = saveAssetsState(dataDir, loaded.projectId, loaded.state);
  if (!saved.ok) return { ok: false, status: 500, error: saved.error };

  return {
    ok: true,
    status: existing ? 200 : 201,
    projectId: saved.projectId,
    revision: saved.state.revision,
    asset: record,
  };
}

export function listAssets(dataDir, projectId = 'default', filters = {}) {
  const loaded = loadAssetsState(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: loaded.status || 400, code: loaded.code, error: loaded.error, backupPath: loaded.backupPath };

  const kindFilter = cleanStr(filters.kind).toLowerCase();
  const sceneFilter = cleanStr(filters.sceneId);
  const shotFilter = cleanStr(filters.shotId);
  const tagFilter = cleanStr(filters.tag);
  const protectedFilter = filters.protected;

  const all = Object.values(loaded.state.assets);
  const filtered = all.filter((a) => {
    if (kindFilter && a.kind !== kindFilter) return false;
    if (sceneFilter && a.sceneId !== sceneFilter) return false;
    if (shotFilter && a.shotId !== shotFilter) return false;
    if (tagFilter && (!Array.isArray(a.tags) || !a.tags.includes(tagFilter))) return false;
    if (protectedFilter === true || protectedFilter === 'true') {
      if (!a.protected) return false;
    } else if (protectedFilter === false || protectedFilter === 'false') {
      if (a.protected) return false;
    }
    return true;
  });

  return {
    ok: true,
    status: 200,
    projectId: loaded.projectId,
    revision: loaded.state.revision,
    count: filtered.length,
    assets: filtered,
  };
}

export function markAssetUsed(dataDir, projectId, assetId, usedByNodeId, opts = {}) {
  const loaded = loadAssetsState(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: loaded.status || 400, code: loaded.code, error: loaded.error, backupPath: loaded.backupPath };

  const revCheck = checkExpectedRevision(loaded.state.revision, opts.expectedRevision);
  if (!revCheck.ok) return revCheck;

  const idCheck = assertSafeSegment(String(assetId || ''));
  if (!idCheck.ok) return { ok: false, status: 400, error: `INVALID_ASSET_ID:${idCheck.error}` };
  const nodeId = cleanStr(usedByNodeId);
  if (!nodeId) return { ok: false, status: 400, error: 'USED_BY_NODE_ID_REQUIRED' };

  const asset = loaded.state.assets[idCheck.value];
  if (!asset) return { ok: false, status: 404, error: 'ASSET_NOT_FOUND' };

  if (!Array.isArray(asset.usedBy)) asset.usedBy = [];
  if (!asset.usedBy.includes(nodeId)) {
    asset.usedBy.push(nodeId);
  }
  asset.refCount = asset.usedBy.length;
  asset.protected = true;
  asset.updatedAt = new Date().toISOString();

  loaded.state.revision += 1;
  const saved = saveAssetsState(dataDir, loaded.projectId, loaded.state);
  if (!saved.ok) return { ok: false, status: 500, error: saved.error };

  return {
    ok: true,
    status: 200,
    projectId: saved.projectId,
    revision: saved.state.revision,
    asset,
  };
}

export function removeAsset(dataDir, projectId, assetId, opts = {}) {
  const loaded = loadAssetsState(dataDir, projectId);
  if (!loaded.ok) return { ok: false, status: loaded.status || 400, code: loaded.code, error: loaded.error, backupPath: loaded.backupPath };

  const revCheck = checkExpectedRevision(loaded.state.revision, opts.expectedRevision);
  if (!revCheck.ok) return revCheck;

  const idCheck = assertSafeSegment(String(assetId || ''));
  if (!idCheck.ok) return { ok: false, status: 400, error: `INVALID_ASSET_ID:${idCheck.error}` };

  const asset = loaded.state.assets[idCheck.value];
  if (!asset) return { ok: false, status: 404, error: 'ASSET_NOT_FOUND' };

  const isInUse = Boolean(asset.protected) || Number(asset.refCount || 0) > 0;
  if (isInUse && !opts.force) {
    return {
      ok: false,
      status: 409,
      error: 'ASSET_IN_USE',
      assetId: asset.id,
      refCount: asset.refCount || 0,
      usedBy: asset.usedBy || [],
      currentRevision: loaded.state.revision,
    };
  }

  delete loaded.state.assets[idCheck.value];
  loaded.state.revision += 1;
  const saved = saveAssetsState(dataDir, loaded.projectId, loaded.state);
  if (!saved.ok) return { ok: false, status: 500, error: saved.error };

  return {
    ok: true,
    status: 200,
    projectId: saved.projectId,
    revision: saved.state.revision,
    removedAssetId: idCheck.value,
    forced: Boolean(isInUse && opts.force),
  };
}

function formatTimestamp(sec, sep = ',') {
  const clamped = Math.max(0, Number.isFinite(Number(sec)) ? Number(sec) : 0);
  const totalMs = Math.round(clamped * 1000);
  const hours = Math.floor(totalMs / 3600000);
  const mins = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${pad(hours, 2)}:${pad(mins, 2)}:${pad(secs, 2)}${sep}${pad(ms, 3)}`;
}

function sanitizeCueText(raw) {
  return String(raw ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeCues(captions = []) {
  if (!Array.isArray(captions)) return [];
  const cues = [];
  let cursor = 0;
  for (const raw of captions) {
    const text = sanitizeCueText(raw?.text);
    if (!text) continue;
    const rawStart = Number(raw?.startSec);
    const startSec = Number.isFinite(rawStart) && rawStart >= 0 ? rawStart : cursor;
    const rawEnd = Number(raw?.endSec);
    const endSec = Number.isFinite(rawEnd) && rawEnd > startSec ? rawEnd : startSec + 0.1;
    cursor = endSec;
    cues.push({
      startSec,
      endSec,
      speaker: sanitizeCueText(raw?.speaker || ''),
      text,
    });
  }
  return cues;
}

export function formatSrt(captions = []) {
  const cues = normalizeCues(captions);
  if (cues.length === 0) return '';
  return cues
    .map((cue, idx) => {
      const line = cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text;
      return `${idx + 1}\n${formatTimestamp(cue.startSec, ',')} --> ${formatTimestamp(cue.endSec, ',')}\n${line}`;
    })
    .join('\n\n') + '\n';
}

export function formatVtt(captions = []) {
  const cues = normalizeCues(captions);
  const header = 'WEBVTT\n';
  if (cues.length === 0) return header;
  const body = cues
    .map((cue) => {
      const line = cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text;
      return `${formatTimestamp(cue.startSec, '.')} --> ${formatTimestamp(cue.endSec, '.')}\n${line}`;
    })
    .join('\n\n');
  return `${header}\n${body}\n`;
}

function atomicWriteText(targetPath, content) {
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${rand}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function atomicCopyFile(srcPath, destPath) {
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.${rand}.tmp`;
  try {
    fs.copyFileSync(srcPath, tmpPath);
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

/**
 * Exports a clean scene-ordered editing package folder (no .zip) with manifest.json, captions.srt, and captions.vtt.
 */
export function exportSceneEditingPackage(dataDir, projectId = 'default', opts = {}) {
  const pCheck = assertSafeSegment(String(projectId || 'default'));
  if (!pCheck.ok) return { ok: false, status: 400, error: pCheck.error };

  const exportNameRaw = cleanStr(opts.exportName || `edit_pkg_${Date.now()}`);
  const expCheck = assertSafeSegment(exportNameRaw);
  if (!expCheck.ok) return { ok: false, status: 400, error: `INVALID_EXPORT_NAME:${expCheck.error}` };

  const strict = opts.strict !== false;
  let sourceItems = Array.isArray(opts.items) ? opts.items : null;

  if (!sourceItems) {
    // Fallback to assets.json + kept shots in production.json
    const prod = loadProductionState(dataDir, pCheck.value);
    const pool = loadAssetsState(dataDir, pCheck.value);
    sourceItems = [];
    if (prod.ok) {
      let order = 1;
      for (const shot of Object.values(prod.state.shots)) {
        if (!shot.keptDraftId) continue;
        const kept = shot.drafts.find((d) => d.draftId === shot.keptDraftId);
        if (!kept) continue;
        sourceItems.push({
          sceneId: kept.meta?.sceneId || 'scene-01',
          shotId: shot.shotId,
          shotOrder: Number.isFinite(Number(kept.meta?.shotOrder)) ? Number(kept.meta.shotOrder) : order,
          label: kept.meta?.label || shot.shotId,
          mediaPath: kept.mediaPath,
          kind: kept.kind || 'video',
        });
        order += 1;
      }
    }
    if (sourceItems.length === 0 && pool.ok) {
      let order = 1;
      for (const a of Object.values(pool.state.assets)) {
        if (!a.path) continue;
        sourceItems.push({
          sceneId: a.sceneId || 'scene-01',
          shotId: a.shotId || a.id,
          shotOrder: Number.isFinite(Number(a.shotOrder)) ? Number(a.shotOrder) : order,
          label: a.label || a.id,
          mediaPath: a.path,
          kind: a.kind,
        });
        order += 1;
      }
    }
  }

  const projectRoot = path.resolve(dataDir, 'projects', pCheck.value);
  const projectExportsBase = path.resolve(projectRoot, 'exports');
  const exportRoot = path.resolve(projectExportsBase, expCheck.value);
  if (!exportRoot.startsWith(projectExportsBase + path.sep)) {
    return { ok: false, status: 400, error: 'EXPORT_PATH_ESCAPE' };
  }
  const baseSym = checkSymlinkEscape(projectExportsBase, projectRoot);
  if (!baseSym.ok) {
    return { ok: false, status: 403, error: 'EXPORT_PATH_ESCAPE' };
  }
  const exportRootSym = checkSymlinkEscape(exportRoot, projectExportsBase);
  if (!exportRootSym.ok) {
    return { ok: false, status: 403, error: 'EXPORT_PATH_ESCAPE' };
  }

  const sorted = [...sourceItems].sort((a, b) => {
    const sa = cleanStr(a.sceneId || 'scene-01');
    const sb = cleanStr(b.sceneId || 'scene-01');
    if (sa !== sb) return sa.localeCompare(sb);
    return (Number(a.shotOrder) || 0) - (Number(b.shotOrder) || 0);
  });

  const sceneIndexMap = new Map();
  const usedRelPaths = new Set();
  const staged = [];
  const skipped = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i];
    const relRaw = String(item.mediaPath || item.filePath || item.path || '').trim().replace(/^media[\\/]/, '');
    const safeIn = resolveSafeMediaRealpath(dataDir, pCheck.value, relRaw);
    if (!safeIn.ok) {
      if (strict) return { ok: false, status: 400, error: `INVALID_MEDIA_PATH:${safeIn.error}`, item };
      skipped.push({ item, reason: safeIn.error });
      continue;
    }
    if (!fs.existsSync(safeIn.path)) {
      if (strict) return { ok: false, status: 404, error: 'MEDIA_NOT_FOUND', path: relRaw };
      skipped.push({ item, reason: 'MEDIA_NOT_FOUND' });
      continue;
    }
    const stat = fs.statSync(safeIn.path);
    if (!stat.isFile() || stat.size === 0) {
      if (strict) return { ok: false, status: 400, error: 'MEDIA_EMPTY', path: relRaw };
      skipped.push({ item, reason: 'MEDIA_EMPTY' });
      continue;
    }

    const rawScene = cleanStr(item.sceneId || 'scene-01');
    if (!sceneIndexMap.has(rawScene)) {
      sceneIndexMap.set(rawScene, sceneIndexMap.size + 1);
    }
    const sceneFolder = `scene-${pad(sceneIndexMap.get(rawScene), 2)}`;
    const shotOrder = Number.isFinite(Number(item.shotOrder)) && Number(item.shotOrder) > 0
      ? Number(item.shotOrder)
      : i + 1;
    const ext = path.extname(safeIn.path).toLowerCase() || '.bin';
    const label = slugLabel(item.label || item.shotId, `shot_${shotOrder}`);
    let outFileName = `shot-${pad(shotOrder, 3)}_${label}${ext}`;
    let relOut = `${sceneFolder}/${outFileName}`;
    let suffix = 2;
    while (usedRelPaths.has(relOut)) {
      outFileName = `shot-${pad(shotOrder, 3)}_${label}_${suffix}${ext}`;
      relOut = `${sceneFolder}/${outFileName}`;
      suffix += 1;
    }
    usedRelPaths.add(relOut);
    staged.push({
      srcPath: safeIn.path,
      relOut,
      sceneFolder,
      sceneId: rawScene,
      shotId: cleanStr(item.shotId || ''),
      shotOrder,
      label,
      kind: cleanStr(item.kind || 'media'),
      size: stat.size,
    });
  }

  fs.mkdirSync(exportRoot, { recursive: true });
  const files = [];
  for (const s of staged) {
    const dest = path.resolve(exportRoot, s.relOut);
    if (!dest.startsWith(exportRoot + path.sep)) {
      return { ok: false, status: 400, error: 'EXPORT_FILE_ESCAPE' };
    }
    const destSym = checkSymlinkEscape(dest, exportRoot);
    if (!destSym.ok) {
      return { ok: false, status: 403, error: 'EXPORT_FILE_ESCAPE' };
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const destSymAfterMkdir = checkSymlinkEscape(dest, exportRoot);
    if (!destSymAfterMkdir.ok) {
      return { ok: false, status: 403, error: 'EXPORT_FILE_ESCAPE' };
    }
    atomicCopyFile(s.srcPath, dest);
    const buf = fs.readFileSync(dest);
    files.push({
      relPath: s.relOut,
      sceneId: s.sceneId,
      sceneFolder: s.sceneFolder,
      shotId: s.shotId,
      shotOrder: s.shotOrder,
      label: s.label,
      kind: s.kind,
      size: s.size,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    });
  }

  const captions = Array.isArray(opts.captions) ? opts.captions : [];
  const srtText = formatSrt(captions);
  const vttText = formatVtt(captions);

  const srtPath = path.join(exportRoot, 'captions.srt');
  const vttPath = path.join(exportRoot, 'captions.vtt');
  const manifestPath = path.join(exportRoot, 'manifest.json');

  for (const outPath of [srtPath, vttPath, manifestPath]) {
    const outSym = checkSymlinkEscape(outPath, exportRoot);
    if (!outSym.ok) {
      return { ok: false, status: 403, error: 'EXPORT_FILE_ESCAPE' };
    }
  }

  atomicWriteText(srtPath, srtText);
  atomicWriteText(vttPath, vttText);

  const manifest = {
    version: '1.0.0',
    projectId: pCheck.value,
    exportName: expCheck.value,
    exportedAt: new Date().toISOString(),
    fileCount: files.length,
    skippedCount: skipped.length,
    captionCount: normalizeCues(captions).length,
    files,
    skipped,
  };
  atomicWriteText(manifestPath, JSON.stringify(manifest, null, 2));

  return {
    ok: true,
    status: 200,
    projectId: pCheck.value,
    exportName: expCheck.value,
    exportDir: exportRoot,
    exportedCount: files.length,
    manifestPath,
    srtPath,
    vttPath,
    manifest,
  };
}

export function createAssetPoolMcpHandlers(dataDir) {
  return {
    asset_register(params = {}) {
      return registerAsset(dataDir, params.projectId || 'default', params.asset || params, {
        expectedRevision: params.expectedRevision,
      });
    },
    asset_list(params = {}) {
      return listAssets(dataDir, params.projectId || 'default', params.filters || params);
    },
    asset_mark_used(params = {}) {
      return markAssetUsed(dataDir, params.projectId || 'default', params.assetId, params.usedByNodeId, {
        expectedRevision: params.expectedRevision,
      });
    },
    export_editing_package(params = {}) {
      return exportSceneEditingPackage(dataDir, params.projectId || 'default', params);
    },
  };
}
