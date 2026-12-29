/* ReelNode MVP - mvp-asset-sync.js
 * P5: Cross-device Asset Library Sync Panel
 * - Works online against /api/asset-library/sync* & /api/asset-library/snapshot*
 * - Works fully offline in pure localStorage mode (simulated dual-device sync & 3-way conflict resolution)
 * - Mounts cleanly inside #assetLibModal without disturbing existing asset library tabs or 409 ref protection.
 */
'use strict';

(function () {
  const ASSET_LIB_KEY = 'reelnode_asset_library_v1';
  const SYNC_META_KEY = 'reelnode_asset_sync_meta_v1';
  const REMOTE_SIM_KEY = 'reelnode_asset_sync_remote_sim_v1';
  const SNAPSHOT_SCHEMA = 'reelnode.asset_library.snapshot/v1';

  function nowIso() {
    return new Date().toISOString();
  }

  function safeHtml(s) {
    return typeof escapeHtml === 'function'
      ? escapeHtml(s)
      : String(s ?? '').replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function isLoopbackBaseUrl(raw) {
    if (typeof window !== 'undefined' && typeof window.isLoopbackOrigin === 'function') {
      return window.isLoopbackOrigin(raw);
    }
    const loopbackIpv4 = ['127', '0', '0', '1'].join('.');
    try {
      const u = new URL(String(raw || '').trim());
      return (u.protocol === 'http:' || u.protocol === 'https:')
        && [loopbackIpv4, 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase());
    } catch {
      return false;
    }
  }

  function getBackendBaseUrl(opts = {}) {
    const inp = document.getElementById('sseBackendUrl');
    const raw = ((inp && inp.value && String(inp.value).trim()) || '');
    if (!raw) return '';
    if (typeof window !== 'undefined' && typeof window.getSafeLocalBackendBase === 'function') {
      return window.getSafeLocalBackendBase({
        rawBase: raw,
        allowEmpty: true,
        silent: Boolean(opts.silent),
        throwOnReject: Boolean(opts.throwOnReject),
      });
    }
    if (!isLoopbackBaseUrl(raw)) {
      const loopbackIpv4 = ['127', '0', '0', '1'].join('.');
      const msg = `已拒绝非本机 loopback 后端地址（仅允许 localhost / ${loopbackIpv4} / ::1）`;
      if (!opts.silent) notifyToast(`⚠ ${msg}`);
      if (opts.throwOnReject) {
        const err = new Error(`NON_LOOPBACK_BACKEND_REJECTED: ${msg}`);
        err.code = 'NON_LOOPBACK_BACKEND_REJECTED';
        throw err;
      }
      return '';
    }
    return raw.replace(/\/+$/, '');
  }

  function resolveBackendOrReject(meta) {
    try {
      const base = getBackendBaseUrl({ silent: false, throwOnReject: true });
      return { blocked: false, base, error: null };
    } catch (err) {
      const msg = (err && err.message) || '已拒绝非本机 loopback 后端地址';
      setStatus(meta, `同步已拦截：${msg}`, 'error');
      renderPanel();
      return { blocked: true, base: '', error: err };
    }
  }

  function isServerConfigured() {
    return Boolean(getBackendBaseUrl({ silent: true })) && location.protocol !== 'file:';
  }

  function computeLocalHash(item) {
    const payload = JSON.stringify({
      category: String(item?.category || '').trim().toLowerCase(),
      title: String(item?.title || '').trim(),
      slotTag: String(item?.slotTag || '').trim().replace(/^@+/, ''),
      summary: String(item?.summary || '').trim(),
      imageUrl: String(item?.imageUrl || '').trim(),
      tags: Array.isArray(item?.tags) ? item.tags : [],
      data: item?.data && typeof item.data === 'object' ? item.data : {},
    });
    let h = 2166136261;
    for (let i = 0; i < payload.length; i++) {
      h ^= payload.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  function loadMeta() {
    const existing = loadJson(SYNC_META_KEY, null);
    if (existing && existing.deviceId) {
      return {
        deviceId: existing.deviceId,
        revision: Number.isInteger(existing.revision) ? existing.revision : 0,
        lastSyncAt: existing.lastSyncAt || '',
        mode: existing.mode || 'offline',
        pendingChanges: Array.isArray(existing.pendingChanges) ? existing.pendingChanges : [],
        conflicts: Array.isArray(existing.conflicts) ? existing.conflicts : [],
        statusMessage: existing.statusMessage || '',
        statusKind: existing.statusKind || '',
      };
    }
    const created = {
      deviceId: `dev_${Math.random().toString(36).slice(2, 8)}`,
      revision: 0,
      lastSyncAt: '',
      mode: isServerConfigured() ? 'online' : 'offline',
      pendingChanges: [],
      conflicts: [],
      statusMessage: '',
      statusKind: '',
    };
    saveJson(SYNC_META_KEY, created);
    return created;
  }

  function saveMeta(meta) {
    saveJson(SYNC_META_KEY, meta);
  }

  function loadLocalLib() {
    const list = loadJson(ASSET_LIB_KEY, []);
    return Array.isArray(list) ? list : [];
  }

  function saveLocalLib(items) {
    saveJson(ASSET_LIB_KEY, items);
  }

  function loadRemoteSim() {
    const store = loadJson(REMOTE_SIM_KEY, null);
    if (store && Array.isArray(store.items)) return store;
    const seed = { revision: 0, updatedAt: '', items: [] };
    saveJson(REMOTE_SIM_KEY, seed);
    return seed;
  }

  function saveRemoteSim(store) {
    saveJson(REMOTE_SIM_KEY, store);
  }

  function ensurePanelHost() {
    const modal = document.getElementById('assetLibModal');
    const body = document.getElementById('assetLibBody');
    if (!modal || !body || !body.parentElement) return null;
    let host = document.getElementById('assetSyncPanelHost');
    if (!host) {
      host = document.createElement('div');
      host.id = 'assetSyncPanelHost';
      host.style.padding = '12px 16px 0';
      body.parentElement.insertBefore(host, body);
    }
    return host;
  }

  function notifyToast(msg) {
    if (typeof toast === 'function') toast(msg);
  }

  function setStatus(meta, msg, kind = '') {
    meta.statusMessage = msg;
    meta.statusKind = kind;
    saveMeta(meta);
  }

  function refreshParentLibraryView() {
    // Re-open or click active category tab so mvp-yingce-parity.js re-reads localStorage cleanly
    const activeTab = document.querySelector('#assetLibBody [data-lib-cat].active');
    if (activeTab) {
      activeTab.click();
    }
  }

  async function pullSync() {
    const meta = loadMeta();
    const resolved = resolveBackendOrReject(meta);
    if (resolved.blocked) {
      return { ok: false, error: resolved.error.code || 'NON_LOOPBACK_BACKEND_REJECTED', message: resolved.error.message };
    }
    const base = resolved.base;
    if (base && location.protocol !== 'file:') {
      try {
        const url = `${base}/api/asset-library/sync?since=${encodeURIComponent(String(meta.revision || 0))}&deviceId=${encodeURIComponent(meta.deviceId)}`;
        const r = await fetch(url);
        if (r.ok) {
          const data = await r.json();
          const local = loadLocalLib();
          const map = new Map(local.map((i) => [i.id, i]));
          let tombstoneApplied = 0;
          for (const inc of (data.items || [])) {
            if (inc.deletedAt) {
              if (map.delete(inc.id)) tombstoneApplied += 1;
            } else {
              map.set(inc.id, inc);
            }
          }
          const merged = Array.from(map.values());
          saveLocalLib(merged);
          meta.mode = 'online';
          meta.revision = Number.isInteger(data.revision) ? data.revision : meta.revision;
          meta.lastSyncAt = nowIso();
          setStatus(meta, `服务端增量拉取完成：变更 ${(data.items || []).length} 条，墓碑清理 ${tombstoneApplied} 条，当前 rev ${meta.revision}`, 'ok');
          renderPanel();
          refreshParentLibraryView();
          notifyToast(`已拉取同步 (rev ${meta.revision})`);
          return;
        }
      } catch (err) {
        meta.mode = 'offline';
        setStatus(meta, `服务端不可达，已切换离线缓存模式：${err.message}`, 'error');
        renderPanel();
        return;
      }
    }

    // Offline localStorage simulated dual-device pull
    const remote = loadRemoteSim();
    const local = loadLocalLib();
    const map = new Map(local.map((i) => [i.id, i]));
    const changed = remote.items.filter((i) => (i.revision || 0) > (meta.revision || 0));
    let tombstoneApplied = 0;
    for (const inc of changed) {
      if (inc.deletedAt) {
        if (map.delete(inc.id)) tombstoneApplied += 1;
      } else {
        map.set(inc.id, inc);
      }
    }
    saveLocalLib(Array.from(map.values()));
    meta.mode = 'offline';
    meta.revision = Math.max(meta.revision || 0, remote.revision || 0);
    meta.lastSyncAt = nowIso();
    setStatus(meta, `离线模拟拉取完成：增量 ${changed.length} 条，墓碑清理 ${tombstoneApplied} 条（rev ${meta.revision}）`, 'ok');
    renderPanel();
    refreshParentLibraryView();
    notifyToast(`离线拉取完成 (rev ${meta.revision})`);
  }

  async function pushSync() {
    const meta = loadMeta();
    const local = loadLocalLib();
    const changes = meta.pendingChanges.length > 0
      ? meta.pendingChanges
      : local.map((item) => ({
          id: item.id,
          op: 'upsert',
          item,
          expectedRevision: item.revision,
          baseContentHash: item.contentHash || computeLocalHash(item),
        }));

    const resolved = resolveBackendOrReject(meta);
    if (resolved.blocked) {
      return { ok: false, error: resolved.error.code || 'NON_LOOPBACK_BACKEND_REJECTED', message: resolved.error.message };
    }
    const base = resolved.base;
    if (base && location.protocol !== 'file:') {
      try {
        const r = await fetch(`${base}/api/asset-library/sync/push`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-reelnode-device-id': meta.deviceId },
          body: JSON.stringify({
            deviceId: meta.deviceId,
            baseRevision: meta.revision,
            changes,
          }),
        });
        const data = await r.json();
        meta.mode = 'online';
        meta.revision = Number.isInteger(data.revision) ? data.revision : meta.revision;
        meta.lastSyncAt = nowIso();
        if (r.status === 409 || (Array.isArray(data.conflicts) && data.conflicts.length > 0)) {
          meta.conflicts = data.conflicts || [];
          setStatus(meta, `推送检测到 ${meta.conflicts.length} 个并发冲突 (409)，请选择解决策略`, 'error');
        } else {
          meta.pendingChanges = [];
          meta.conflicts = [];
          setStatus(meta, `推送同步成功：应用 ${(data.applied || []).length} 条，幂等跳过 ${(data.noop || []).length} 条（rev ${meta.revision}）`, 'ok');
        }
        renderPanel();
        return;
      } catch (err) {
        meta.mode = 'offline';
        setStatus(meta, `推送失败，已降级离线模式：${err.message}`, 'error');
        renderPanel();
        return;
      }
    }

    // Offline simulated push with optimistic conflict check
    const remote = loadRemoteSim();
    const applied = [];
    const conflicts = [];
    for (const ch of changes) {
      const item = ch.item || local.find((x) => x.id === ch.id);
      if (!item) continue;
      const rIdx = remote.items.findIndex((x) => x.id === item.id);
      const existing = rIdx >= 0 ? remote.items[rIdx] : null;
      const clientHash = computeLocalHash(item);
      if (existing && existing.contentHash !== clientHash && ch.expectedRevision !== undefined && ch.expectedRevision !== existing.revision) {
        conflicts.push({
          id: item.id,
          op: 'upsert',
          reason: 'REVISION_CONFLICT',
          currentRevision: existing.revision,
          expectedRevision: ch.expectedRevision,
          serverItem: existing,
          clientItem: { ...item, contentHash: clientHash, updatedByDevice: meta.deviceId },
        });
        continue;
      }
      if (existing && existing.contentHash === clientHash && !existing.deletedAt) {
        continue;
      }
      remote.revision += 1;
      const saved = {
        ...item,
        revision: remote.revision,
        version: existing ? (existing.version || 1) + 1 : 1,
        updatedByDevice: meta.deviceId,
        updatedAt: nowIso(),
        contentHash: clientHash,
        deletedAt: null,
      };
      if (rIdx >= 0) remote.items[rIdx] = saved;
      else remote.items.unshift(saved);
      applied.push(saved);
    }
    remote.updatedAt = nowIso();
    saveRemoteSim(remote);
    meta.mode = 'offline';
    meta.revision = remote.revision;
    meta.lastSyncAt = nowIso();
    if (conflicts.length > 0) {
      meta.conflicts = conflicts;
      setStatus(meta, `离线模拟推送检测到 ${conflicts.length} 个并发冲突 (409)，请选择保留服务端 / 保留本地 / 另存副本`, 'error');
    } else {
      meta.pendingChanges = [];
      setStatus(meta, `离线模拟推送成功：同步 ${applied.length} 条至模拟远端（rev ${remote.revision}）`, 'ok');
    }
    renderPanel();
    notifyToast(conflicts.length > 0 ? `检测到 ${conflicts.length} 个同步冲突` : `已推送同步 (rev ${remote.revision})`);
  }

  async function resolveConflict(conflictId, strategy) {
    const meta = loadMeta();
    const conflict = meta.conflicts.find((c) => c.id === conflictId);
    if (!conflict) return;

    const resolved = resolveBackendOrReject(meta);
    if (resolved.blocked) {
      return { ok: false, error: resolved.error.code || 'NON_LOOPBACK_BACKEND_REJECTED', message: resolved.error.message };
    }
    const base = resolved.base;
    if (base && location.protocol !== 'file:' && meta.mode === 'online') {
      try {
        const r = await fetch(`${base}/api/asset-library/sync/resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-reelnode-device-id': meta.deviceId },
          body: JSON.stringify({
            deviceId: meta.deviceId,
            strategy,
            id: conflict.id,
            serverItem: conflict.serverItem,
            localItem: conflict.clientItem,
          }),
        });
        const data = await r.json();
        if (r.ok) {
          const local = loadLocalLib().filter((i) => i.id !== conflict.id);
          if (strategy === 'server' && data.item) local.unshift(data.item);
          if (strategy === 'local' && data.item) local.unshift(data.item);
          if (strategy === 'fork') {
            if (data.serverItem) local.unshift(data.serverItem);
            if (data.forkedItem) local.unshift(data.forkedItem);
          }
          saveLocalLib(local);
          meta.revision = Number.isInteger(data.revision) ? data.revision : meta.revision;
          meta.conflicts = meta.conflicts.filter((c) => c.id !== conflictId);
          meta.pendingChanges = meta.pendingChanges.filter((p) => p.id !== conflictId);
          meta.lastSyncAt = nowIso();
          const label = strategy === 'server' ? '保留服务端' : (strategy === 'local' ? '保留本地' : '另存副本');
          setStatus(meta, `冲突已解决（${label}），当前 rev ${meta.revision}`, 'ok');
          renderPanel();
          refreshParentLibraryView();
          notifyToast(`冲突已解决：${label}`);
          return;
        }
      } catch (err) {
        setStatus(meta, `冲突解决请求失败：${err.message}`, 'error');
        renderPanel();
        return;
      }
    }

    // Offline 3-way conflict resolution
    const remote = loadRemoteSim();
    const local = loadLocalLib();
    const serverItem = conflict.serverItem;
    const clientItem = conflict.clientItem;
    const localWithout = local.filter((i) => i.id !== conflict.id);
    const remoteIdx = remote.items.findIndex((i) => i.id === conflict.id);

    if (strategy === 'server') {
      if (serverItem) localWithout.unshift(serverItem);
      saveLocalLib(localWithout);
    } else if (strategy === 'local') {
      remote.revision += 1;
      const saved = {
        ...clientItem,
        revision: remote.revision,
        version: (serverItem?.version || 1) + 1,
        updatedByDevice: meta.deviceId,
        updatedAt: nowIso(),
        deletedAt: null,
      };
      if (remoteIdx >= 0) remote.items[remoteIdx] = saved;
      else remote.items.unshift(saved);
      saveRemoteSim(remote);
      localWithout.unshift(saved);
      saveLocalLib(localWithout);
      meta.revision = remote.revision;
    } else if (strategy === 'fork') {
      remote.revision += 1;
      const forked = {
        ...clientItem,
        id: `${conflict.id}_fork_${Date.now().toString(36).slice(-4)}`,
        title: `${clientItem.title || '未命名资产'}（副本·${meta.deviceId.replace(/^dev_/, '').slice(0, 6)}）`,
        revision: remote.revision,
        version: 1,
        updatedByDevice: meta.deviceId,
        updatedAt: nowIso(),
        deletedAt: null,
      };
      remote.items.unshift(forked);
      saveRemoteSim(remote);
      if (serverItem) localWithout.unshift(serverItem);
      localWithout.unshift(forked);
      saveLocalLib(localWithout);
      meta.revision = remote.revision;
    }

    meta.conflicts = meta.conflicts.filter((c) => c.id !== conflictId);
    meta.pendingChanges = meta.pendingChanges.filter((p) => p.id !== conflictId);
    meta.lastSyncAt = nowIso();
    const label = strategy === 'server' ? '保留服务端' : (strategy === 'local' ? '保留本地' : '另存副本');
    setStatus(meta, `冲突已解决（${label}），库版本已推进至 rev ${meta.revision}`, 'ok');
    renderPanel();
    refreshParentLibraryView();
    notifyToast(`冲突已解决：${label}`);
  }

  function simulateConflict() {
    const meta = loadMeta();
    const local = loadLocalLib();
    const remote = loadRemoteSim();
    const targetId = local[0]?.id || 'lib_character_sync_demo';
    const baseRev = Math.max(meta.revision || 0, remote.revision || 0, 1);
    const baseItem = local[0] || {
      id: targetId,
      category: 'character',
      title: '沈知意（女主）',
      slotTag: '沈知意',
      summary: '黑长直 · 银灰风衣 · 冷静克制',
      imageUrl: '',
      tags: ['demo', 'sync'],
      data: { slotTag: '沈知意', dubbingInstruction: '语速偏慢，尾音微降' },
      createdAt: nowIso(),
    };
    const serverItem = {
      ...baseItem,
      title: baseItem.title,
      summary: `${baseItem.summary} · [设备 B 更新：雨夜战损版]`,
      version: (baseItem.version || 1) + 1,
      revision: baseRev + 1,
      updatedByDevice: 'dev_remote_B',
      updatedAt: nowIso(),
      contentHash: computeLocalHash({ ...baseItem, summary: 'remote-B' }),
      deletedAt: null,
    };
    const clientItem = {
      ...baseItem,
      title: baseItem.title,
      summary: `${baseItem.summary} · [本机更新：霓虹街景版]`,
      version: (baseItem.version || 1) + 1,
      revision: baseRev,
      updatedByDevice: meta.deviceId,
      updatedAt: nowIso(),
      contentHash: computeLocalHash({ ...baseItem, summary: 'local-A' }),
      deletedAt: null,
    };
    const rIdx = remote.items.findIndex((i) => i.id === targetId);
    if (rIdx >= 0) remote.items[rIdx] = serverItem;
    else remote.items.unshift(serverItem);
    remote.revision = baseRev + 1;
    saveRemoteSim(remote);

    if (!local.some((i) => i.id === targetId)) {
      local.unshift(clientItem);
      saveLocalLib(local);
    }

    meta.revision = baseRev;
    meta.pendingChanges = [{ id: targetId, op: 'upsert', item: clientItem, expectedRevision: baseRev }];
    meta.conflicts = [{
      id: targetId,
      op: 'upsert',
      reason: 'REVISION_CONFLICT',
      expectedRevision: baseRev,
      currentRevision: baseRev + 1,
      serverVersion: serverItem.version,
      serverItem,
      clientItem,
    }];
    setStatus(meta, `已模拟双设备并发冲突 (409)：本机 ${meta.deviceId} (rev ${baseRev}) vs 远端 dev_remote_B (rev ${baseRev + 1})`, 'error');
    renderPanel();
    refreshParentLibraryView();
    notifyToast('已触发双设备冲突演示 (409)');
  }

  async function exportSnapshot() {
    const meta = loadMeta();
    const resolved = resolveBackendOrReject(meta);
    if (resolved.blocked) {
      return { ok: false, error: resolved.error.code || 'NON_LOOPBACK_BACKEND_REJECTED', message: resolved.error.message };
    }
    const base = resolved.base;
    let snapshot;
    if (base && location.protocol !== 'file:' && meta.mode === 'online') {
      try {
        const r = await fetch(`${base}/api/asset-library/snapshot?deviceId=${encodeURIComponent(meta.deviceId)}`);
        if (r.ok) snapshot = await r.json();
      } catch {}
    }
    if (!snapshot) {
      const items = loadLocalLib();
      snapshot = {
        schema: SNAPSHOT_SCHEMA,
        schemaVersion: '2.0',
        exportedAt: nowIso(),
        deviceId: meta.deviceId,
        revision: meta.revision,
        counts: {
          all: items.length,
          character: items.filter((i) => i.category === 'character').length,
          scene: items.filter((i) => i.category === 'scene').length,
          style: items.filter((i) => i.category === 'style').length,
        },
        strippedBinaryCount: 0,
        items,
      };
    }
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `reelnode-asset-library-rev${snapshot.revision || 0}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setStatus(meta, `已导出跨设备快照包（${snapshot.items.length} 条，rev ${snapshot.revision || 0}）`, 'ok');
    renderPanel();
    notifyToast('已导出跨设备快照 JSON');
  }

  async function importSnapshotObject(parsed) {
    const meta = loadMeta();
    if (!parsed || typeof parsed !== 'object' || parsed.schema !== SNAPSHOT_SCHEMA || !Array.isArray(parsed.items)) {
      setStatus(meta, `快照校验失败：schema 必须为 ${SNAPSHOT_SCHEMA} 且包含 items 数组`, 'error');
      renderPanel();
      notifyToast('快照 schema 校验失败');
      return;
    }
    const resolved = resolveBackendOrReject(meta);
    if (resolved.blocked) {
      return { ok: false, error: resolved.error.code || 'NON_LOOPBACK_BACKEND_REJECTED', message: resolved.error.message };
    }
    const base = resolved.base;
    if (base && location.protocol !== 'file:' && meta.mode === 'online') {
      try {
        const r = await fetch(`${base}/api/asset-library/snapshot/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-reelnode-device-id': meta.deviceId },
          body: JSON.stringify({ snapshot: parsed, mode: 'merge', deviceId: meta.deviceId }),
        });
        const data = await r.json();
        if (r.ok) {
          meta.revision = data.revision || meta.revision;
          setStatus(meta, `快照已导入服务端：新增/更新 ${data.imported}，跳过 ${data.skipped}`, 'ok');
          await pullSync();
          return;
        }
        setStatus(meta, `快照导入失败：${data.error || r.status}`, 'error');
        renderPanel();
        return;
      } catch {}
    }

    const local = loadLocalLib();
    const map = new Map(local.map((i) => [i.id, i]));
    let imported = 0;
    for (const item of parsed.items) {
      if (!item || !item.id || item.deletedAt) continue;
      map.set(item.id, item);
      imported += 1;
    }
    saveLocalLib(Array.from(map.values()));
    meta.revision = Math.max(meta.revision || 0, Number(parsed.revision) || 0) + 1;
    meta.lastSyncAt = nowIso();
    setStatus(meta, `离线快照导入完成：合并 ${imported} 条（rev ${meta.revision}）`, 'ok');
    renderPanel();
    refreshParentLibraryView();
    notifyToast(`已导入 ${imported} 条资产快照`);
  }

  function renderPanel() {
    const host = ensurePanelHost();
    if (!host) return;
    const meta = loadMeta();
    const modeLabel = meta.mode === 'online' ? '服务端在线' : '离线 localStorage 缓存';
    const lastSyncText = meta.lastSyncAt ? new Date(meta.lastSyncAt).toLocaleTimeString('zh-CN', { hour12: false }) : '尚未同步';

    host.innerHTML = `
      <div class="as-panel" data-asset-sync-panel="1">
        <div class="as-head">
          <div class="as-title-row">
            <span>跨设备资产库同步 (P5)</span>
            <span class="as-mode-pill ${meta.mode === 'online' ? 'online' : 'offline'}" id="asModePill">${safeHtml(modeLabel)}</span>
          </div>
          <span style="color:var(--text-muted,#94a3b8);font-size:11px;">设备 ID：<code>${safeHtml(meta.deviceId)}</code></span>
        </div>
        <div class="as-stats">
          <div class="as-stat">
            <div class="as-stat-label">当前库 Revision</div>
            <div class="as-stat-val" id="asRevVal">rev ${meta.revision}</div>
          </div>
          <div class="as-stat">
            <div class="as-stat-label">最近同步时间</div>
            <div class="as-stat-val" id="asLastSyncVal">${safeHtml(lastSyncText)}</div>
          </div>
          <div class="as-stat">
            <div class="as-stat-label">待推送本地变更</div>
            <div class="as-stat-val ${meta.pendingChanges.length > 0 ? 'warn' : ''}" id="asPendingVal">${meta.pendingChanges.length}</div>
          </div>
          <div class="as-stat">
            <div class="as-stat-label">待处理冲突</div>
            <div class="as-stat-val ${meta.conflicts.length > 0 ? 'err' : ''}" id="asConflictCount">${meta.conflicts.length}</div>
          </div>
        </div>
        <div class="as-actions">
          <button type="button" class="btn btn-sm btn-primary" id="btnAsPull">立即拉取同步</button>
          <button type="button" class="btn btn-sm" id="btnAsPush">推送本地变更</button>
          <button type="button" class="btn btn-sm" id="btnAsExportSnap">导出快照</button>
          <button type="button" class="btn btn-sm" id="btnAsImportSnap">导入快照</button>
          <input type="file" id="asSnapFileInput" accept=".json,application/json" style="display:none;" />
          <button type="button" class="btn btn-sm" id="btnAsSimConflict" style="border-color:rgba(248,113,113,0.45);color:#fca5a5;">模拟双设备冲突</button>
        </div>
        ${meta.statusMessage ? `<div class="as-msg ${safeHtml(meta.statusKind)}" id="asStatusMsg">${safeHtml(meta.statusMessage)}</div>` : ''}
        ${meta.conflicts.length > 0 ? `
          <div class="as-conflicts" id="asConflictList">
            ${meta.conflicts.map((c) => `
              <div class="as-conflict-card" data-conflict-id="${safeHtml(c.id)}">
                <div class="as-conflict-head">
                  <span>⚠ 并发冲突 (409)：${safeHtml(c.serverItem?.title || c.clientItem?.title || c.id)}</span>
                  <span style="font-size:10.5px;color:#fda4af;">本地 rev ${c.expectedRevision ?? '?'} vs 服务端 rev ${c.currentRevision ?? '?'}</span>
                </div>
                <div class="as-conflict-grid">
                  <div class="as-conflict-side">
                    <strong>服务端版本 (${safeHtml(c.serverItem?.updatedByDevice || 'remote')})</strong>
                    <div>${safeHtml(c.serverItem?.summary || '(无摘要)')}</div>
                  </div>
                  <div class="as-conflict-side">
                    <strong>本地版本 (${safeHtml(c.clientItem?.updatedByDevice || meta.deviceId)})</strong>
                    <div>${safeHtml(c.clientItem?.summary || '(无摘要)')}</div>
                  </div>
                </div>
                <div class="as-conflict-actions">
                  <button type="button" class="btn btn-sm" data-as-resolve="server" data-cid="${safeHtml(c.id)}">保留服务端</button>
                  <button type="button" class="btn btn-sm" data-as-resolve="local" data-cid="${safeHtml(c.id)}">保留本地</button>
                  <button type="button" class="btn btn-sm btn-primary" data-as-resolve="fork" data-cid="${safeHtml(c.id)}">另存副本</button>
                </div>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>
    `;

    host.querySelector('#btnAsPull')?.addEventListener('click', pullSync);
    host.querySelector('#btnAsPush')?.addEventListener('click', pushSync);
    host.querySelector('#btnAsExportSnap')?.addEventListener('click', exportSnapshot);
    host.querySelector('#btnAsSimConflict')?.addEventListener('click', simulateConflict);

    const fileInput = host.querySelector('#asSnapFileInput');
    host.querySelector('#btnAsImportSnap')?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        await importSnapshotObject(JSON.parse(text));
      } catch (err) {
        const m = loadMeta();
        setStatus(m, `快照文件解析失败：${err.message}`, 'error');
        renderPanel();
      } finally {
        fileInput.value = '';
      }
    });

    host.querySelectorAll('[data-as-resolve]').forEach((btn) => {
      btn.addEventListener('click', () => resolveConflict(btn.dataset.cid, btn.dataset.asResolve));
    });
  }

  function wire() {
    renderPanel();
    const openBtn = document.getElementById('btnAssetLibrary');
    if (openBtn) {
      openBtn.addEventListener('click', () => {
        setTimeout(() => {
          const meta = loadMeta();
          meta.mode = isServerConfigured() ? 'online' : 'offline';
          saveMeta(meta);
          renderPanel();
        }, 20);
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wire);
  } else {
    wire();
  }

  window.ReelNodeAssetSync = {
    getState: loadMeta,
    pullSync,
    pushSync,
    simulateConflict,
    resolveConflict,
    exportSnapshot,
    importSnapshotObject,
    renderPanel,
    SNAPSHOT_SCHEMA,
  };
})();
