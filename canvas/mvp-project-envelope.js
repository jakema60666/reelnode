/* ReelNode MVP - mvp-project-envelope.js
 * P0-5: Single Project Document Envelope + Legacy reelnode_* Key Migration + Revision Conflict Guard.
 * Loaded FIRST in reelnode-mvp.html (before mvp-core.js) so all subsequent modules inherit:
 *  - unified envelope schema: { schemaVersion, revision, updatedAt, projectId, sections }
 *  - non-destructive migration of existing reelnode_* localStorage keys into envelope.sections
 *  - backfill of missing legacy keys from envelope.sections on startup
 *  - write mirroring of reelnode_* keys into envelope.sections (via safe storage interception)
 *  - optimistic revision conflict detection with backup preservation (never silently overwrites)
 *  - persistent sections for subjectVault & cameraConfig
 *  - JSON export/import helpers preserving the full envelope
 */
'use strict';

(function (global) {
  const SCHEMA_VERSION = 1;
  const ENVELOPE_PREFIX = 'reelnode_project_envelope_v1::';
  const CONFLICT_BACKUP_PREFIX = 'reelnode_project_envelope_conflict_backup_v1::';
  const ACTIVE_PROJECT_KEY = 'reelnode_active_project_id_v1';
  const SETTINGS_KEY = 'reelnode_studio_settings_v1';
  const TRACKED_PREFIX = 'reelnode_';
  const EXCLUDED_KEYS = new Set([
    ACTIVE_PROJECT_KEY,
    SETTINGS_KEY,
  ]);
  const EXCLUDED_KEY_PATTERN = /(key|settings)/i;
  const SECRET_FIELD_RE = /(?:api[_-]?key|secret|token|password|credential|access[_-]?key|private[_-]?key|gemini[_-]?key|llm[_-]?key)/i;
  const SECRET_KEY_SUFFIX_RE = /(?:Key|KEY|[_-]key)$/;
  const IMPORT_ENDPOINT_RE = /^(?:gemini|llm|omni|bgm)(?:url|endpoint)$/i;

  let _storageRef = null;
  let _installed = false;
  let _rawSetItem = null;
  let _rawGetItem = null;
  let _rawRemoveItem = null;
  let _internalWrite = false;
  let _lastKnownRevision = new Map(); // projectId -> number
  let _lastConflict = null;
  let _activeProjectId = 'default';

  function isExcludedKey(key) {
    const k = String(key || '');
    if (!k.startsWith(TRACKED_PREFIX)) return true;
    if (EXCLUDED_KEYS.has(k)) return true;
    if (k.startsWith(ENVELOPE_PREFIX)) return true;
    if (k.startsWith(CONFLICT_BACKUP_PREFIX)) return true;
    if (EXCLUDED_KEY_PATTERN.test(k)) return true;
    return false;
  }

  function isForbiddenSectionKey(key) {
    const k = String(key || '');
    if (!k) return false;
    if (/^settings$/i.test(k)) return true;
    if (EXCLUDED_KEYS.has(k)) return true;
    if (k.startsWith(TRACKED_PREFIX) && EXCLUDED_KEY_PATTERN.test(k)) return true;
    return false;
  }

  function stripSecretsDeep(value, opts, seen) {
    if (value === null || value === undefined || typeof value !== 'object') return value;
    const options = opts && typeof opts === 'object' ? opts : {};
    const dropEndpoints = Boolean(options.dropEndpoints);
    const visited = seen || new WeakSet();
    if (visited.has(value)) return undefined;
    visited.add(value);
    if (Array.isArray(value)) {
      return value.map((item) => stripSecretsDeep(item, options, visited));
    }
    const out = {};
    Object.keys(value).forEach((k) => {
      if (isForbiddenSectionKey(k)) return;
      if (SECRET_FIELD_RE.test(k) || SECRET_KEY_SUFFIX_RE.test(k)) return;
      if (dropEndpoints && IMPORT_ENDPOINT_RE.test(k)) return;
      const next = stripSecretsDeep(value[k], options, visited);
      if (next !== undefined) out[k] = next;
    });
    return out;
  }

  function stripForbiddenSectionsInPlace(sections) {
    if (!sections || typeof sections !== 'object') return false;
    let removed = false;
    Object.keys(sections).forEach((k) => {
      if (isForbiddenSectionKey(k)) {
        delete sections[k];
        removed = true;
      }
    });
    return removed;
  }

  function envelopeKey(projectId) {
    const pid = sanitizeProjectId(projectId);
    return ENVELOPE_PREFIX + pid;
  }

  function sanitizeProjectId(raw) {
    const s = String(raw || '').trim();
    return s || 'default';
  }

  function resolveCurrentProjectId() {
    try {
      if (global && typeof global.getCurrentProjectId === 'function') {
        const id = global.getCurrentProjectId();
        if (id) return sanitizeProjectId(id);
      }
      if (global && global.state && global.state.projectId) {
        return sanitizeProjectId(global.state.projectId);
      }
    } catch { /* ignore */ }
    return _activeProjectId || 'default';
  }

  function getStorage() {
    if (_storageRef) return _storageRef;
    try {
      if (global && global.localStorage) return global.localStorage;
    } catch { /* ignore */ }
    return null;
  }

  function rawGet(storage, key) {
    if (!storage) return null;
    if (_rawGetItem && storage === _storageRef) return _rawGetItem.call(storage, key);
    return storage.getItem(key);
  }

  function rawSet(storage, key, val) {
    if (!storage) return;
    _internalWrite = true;
    try {
      if (_rawSetItem && storage === _storageRef) _rawSetItem.call(storage, key, val);
      else storage.setItem(key, val);
    } finally {
      _internalWrite = false;
    }
  }

  function rawRemove(storage, key) {
    if (!storage) return;
    _internalWrite = true;
    try {
      if (_rawRemoveItem && storage === _storageRef) _rawRemoveItem.call(storage, key);
      else storage.removeItem(key);
    } finally {
      _internalWrite = false;
    }
  }

  function safeParseJson(raw) {
    if (typeof raw !== 'string') return raw;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }

  function safeStringify(val) {
    return typeof val === 'string' ? val : JSON.stringify(val);
  }

  function cloneValue(val) {
    if (val === undefined) return undefined;
    try {
      return JSON.parse(JSON.stringify(val));
    } catch {
      return val;
    }
  }

  function makeEmptyEnvelope(projectId) {
    return {
      schemaVersion: SCHEMA_VERSION,
      revision: 0,
      updatedAt: new Date().toISOString(),
      projectId: sanitizeProjectId(projectId),
      sections: {},
    };
  }

  function readEnvelopeRaw(projectId, storage) {
    const st = storage || getStorage();
    const pid = sanitizeProjectId(projectId || resolveCurrentProjectId());
    if (!st) return null;
    try {
      const raw = rawGet(st, envelopeKey(pid));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      if (!parsed.sections || typeof parsed.sections !== 'object') parsed.sections = {};
      const cleanedForbidden = stripForbiddenSectionsInPlace(parsed.sections);
      return {
        schemaVersion: Number(parsed.schemaVersion) || SCHEMA_VERSION,
        revision: Math.max(0, Number(parsed.revision) || 0),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
        projectId: sanitizeProjectId(parsed.projectId || pid),
        sections: parsed.sections,
        _hadForbiddenSections: cleanedForbidden,
      };
    } catch {
      return null;
    }
  }

  function notifyConflict(info) {
    const msg = `检测到项目信封版本冲突（本地 rev ${info.expectedRevision}，存储 rev ${info.actualRevision}）。已保留备份：${info.backupKey}，未覆盖外部更改。`;
    try {
      if (typeof global.logActivity === 'function') global.logActivity(msg, 'warn');
    } catch { /* ignore */ }
    try {
      if (typeof global.toast === 'function') global.toast(`⚠ ${msg}`);
    } catch { /* ignore */ }
    try {
      if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
        global.dispatchEvent(new global.CustomEvent('reelnode:envelope-conflict', { detail: info }));
      }
    } catch { /* ignore */ }
  }

  function writeEnvelope(projectId, nextSections, opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const st = options.storage || getStorage();
    const pid = sanitizeProjectId(projectId || resolveCurrentProjectId());
    const stored = readEnvelopeRaw(pid, st);
    const storedRev = stored ? stored.revision : 0;
    const expectedRev = _lastKnownRevision.has(pid) ? _lastKnownRevision.get(pid) : storedRev;

    if (!options.force && stored && storedRev > expectedRev) {
      const ts = Date.now();
      const backupKey = `${CONFLICT_BACKUP_PREFIX}${pid}::${ts}`;
      const attempted = {
        schemaVersion: SCHEMA_VERSION,
        revision: expectedRev + 1,
        baseRevision: expectedRev,
        storedRevision: storedRev,
        updatedAt: new Date().toISOString(),
        projectId: pid,
        reason: 'revision_conflict',
        sections: cloneValue(nextSections || {}),
      };
      try {
        rawSet(st, backupKey, JSON.stringify(attempted));
      } catch { /* ignore */ }
      _lastConflict = {
        projectId: pid,
        expectedRevision: expectedRev,
        actualRevision: storedRev,
        backupKey,
        attemptedEnvelope: attempted,
        storedEnvelope: stored,
        detectedAt: new Date().toISOString(),
      };
      if (!options.silent) notifyConflict(_lastConflict);
      return {
        ok: false,
        conflict: true,
        projectId: pid,
        expectedRevision: expectedRev,
        actualRevision: storedRev,
        backupKey,
        storedEnvelope: stored,
      };
    }

    const nextRev = Math.max(storedRev, expectedRev) + 1;
    const envelope = {
      schemaVersion: SCHEMA_VERSION,
      revision: nextRev,
      updatedAt: new Date().toISOString(),
      projectId: pid,
      sections: cloneValue(nextSections || {}),
    };
    try {
      rawSet(st, envelopeKey(pid), JSON.stringify(envelope));
      _lastKnownRevision.set(pid, nextRev);
      if (_lastConflict && _lastConflict.projectId === pid) _lastConflict = null;
      return { ok: true, conflict: false, envelope };
    } catch (err) {
      return { ok: false, conflict: false, error: err && err.message ? err.message : 'STORAGE_WRITE_FAILED' };
    }
  }

  function listLegacyKeys(storage) {
    const st = storage || getStorage();
    if (!st) return [];
    const keys = [];
    const len = Number(st.length) || 0;
    for (let i = 0; i < len; i += 1) {
      const k = typeof st.key === 'function' ? st.key(i) : null;
      if (k && !isExcludedKey(k)) keys.push(k);
    }
    return keys;
  }

  function migrateAndBackfill(projectId, storage) {
    const st = storage || getStorage();
    const pid = sanitizeProjectId(projectId || resolveCurrentProjectId());
    if (!st) return makeEmptyEnvelope(pid);

    const existing = readEnvelopeRaw(pid, st);
    const base = existing || makeEmptyEnvelope(pid);
    const sections = cloneValue(base.sections || {});
    let dirty = !existing || Boolean(existing && existing._hadForbiddenSections);
    if (stripForbiddenSectionsInPlace(sections)) dirty = true;
    let migratedCount = 0;
    let backfilledCount = 0;

    // 1. Migrate legacy keys -> envelope.sections (non-destructive; never deletes legacy keys)
    const legacyKeys = listLegacyKeys(st);
    legacyKeys.forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(sections, key)) return;
      try {
        const raw = rawGet(st, key);
        if (raw !== null && raw !== undefined) {
          sections[key] = safeParseJson(raw);
          migratedCount += 1;
          dirty = true;
        }
      } catch { /* ignore */ }
    });

    // 2. Backfill missing legacy keys from envelope.sections so existing modules read seamlessly
    Object.keys(sections).forEach((key) => {
      if (isExcludedKey(key)) return;
      try {
        const cur = rawGet(st, key);
        if (cur === null || cur === undefined) {
          const val = sections[key];
          if (val !== undefined && val !== null) {
            rawSet(st, key, safeStringify(val));
            backfilledCount += 1;
          }
        }
      } catch { /* ignore */ }
    });

    if (existing) {
      _lastKnownRevision.set(pid, existing.revision);
    } else {
      _lastKnownRevision.set(pid, 0);
    }

    if (dirty) {
      const res = writeEnvelope(pid, sections, { storage: st, silent: true, force: true });
      if (res.ok && res.envelope) {
        return Object.assign({}, res.envelope, { migratedCount, backfilledCount });
      }
    }
    return Object.assign({}, base, { migratedCount, backfilledCount });
  }

  function mirrorLegacySet(key, valueStr, storage) {
    if (_internalWrite || isExcludedKey(key) || isForbiddenSectionKey(key)) return;
    const st = storage || getStorage();
    const pid = resolveCurrentProjectId();
    const existing = readEnvelopeRaw(pid, st) || makeEmptyEnvelope(pid);
    const sections = cloneValue(existing.sections || {});
    stripForbiddenSectionsInPlace(sections);
    sections[key] = safeParseJson(valueStr);
    // Do not throw into callers that expect localStorage.setItem to succeed,
    // but check revision conflict and preserve backup cleanly.
    writeEnvelope(pid, sections, { storage: st });
  }

  function mirrorLegacyRemove(key, storage) {
    if (_internalWrite || isExcludedKey(key)) return;
    const st = storage || getStorage();
    const pid = resolveCurrentProjectId();
    const existing = readEnvelopeRaw(pid, st);
    if (!existing || !existing.sections) return;
    if (!Object.prototype.hasOwnProperty.call(existing.sections, key)) return;
    const sections = cloneValue(existing.sections);
    delete sections[key];
    writeEnvelope(pid, sections, { storage: st });
  }

  function install(customStorage, opts) {
    const st = customStorage || getStorage();
    if (!st) return false;
    const options = opts && typeof opts === 'object' ? opts : {};
    if (options.projectId) _activeProjectId = sanitizeProjectId(options.projectId);

    // Avoid double-wrapping the exact same storage instance
    if (_installed && _storageRef === st) {
      return true;
    }

    // Save raw methods before wrapping
    _storageRef = st;
    if (typeof global.Storage !== 'undefined' && global.Storage.prototype && st instanceof global.Storage) {
      const proto = global.Storage.prototype;
      _rawSetItem = proto.setItem;
      _rawGetItem = proto.getItem;
      _rawRemoveItem = proto.removeItem;
      if (!proto.__rnEnvelopePatched) {
        proto.__rnEnvelopePatched = true;
        proto.setItem = function setItemPatched(key, val) {
          _rawSetItem.call(this, key, val);
          if (this === _storageRef && !_internalWrite && !isExcludedKey(key)) {
            mirrorLegacySet(String(key), String(val), this);
          }
        };
        proto.removeItem = function removeItemPatched(key) {
          _rawRemoveItem.call(this, key);
          if (this === _storageRef && !_internalWrite && !isExcludedKey(key)) {
            mirrorLegacyRemove(String(key), this);
          }
        };
      }
    } else if (typeof st.setItem === 'function') {
      // Plain mock localStorage object (e.g., Node VM tests)
      _rawSetItem = st.setItem;
      _rawGetItem = st.getItem;
      _rawRemoveItem = st.removeItem;
      st.setItem = function setItemWrapped(key, val) {
        _rawSetItem.call(this, key, val);
        if (!_internalWrite && !isExcludedKey(key)) {
          mirrorLegacySet(String(key), String(val), this);
        }
      };
      if (typeof _rawRemoveItem === 'function') {
        st.removeItem = function removeItemWrapped(key) {
          _rawRemoveItem.call(this, key);
          if (!_internalWrite && !isExcludedKey(key)) {
            mirrorLegacyRemove(String(key), this);
          }
        };
      }
    }
    _installed = true;
    migrateAndBackfill(_activeProjectId, st);
    return true;
  }

  function getEnvelope(projectId) {
    const pid = sanitizeProjectId(projectId || resolveCurrentProjectId());
    return readEnvelopeRaw(pid) || makeEmptyEnvelope(pid);
  }

  function getSection(name, fallback, projectId) {
    const env = getEnvelope(projectId);
    if (env.sections && Object.prototype.hasOwnProperty.call(env.sections, name)) {
      return cloneValue(env.sections[name]);
    }
    return fallback !== undefined ? cloneValue(fallback) : null;
  }

  function setSection(name, value, opts) {
    if (isForbiddenSectionKey(name)) {
      return { ok: false, skipped: true, error: 'EXCLUDED_SECRET_SECTION' };
    }
    const options = opts && typeof opts === 'object' ? opts : {};
    const pid = sanitizeProjectId(options.projectId || resolveCurrentProjectId());
    const st = options.storage || getStorage();
    const env = readEnvelopeRaw(pid, st) || makeEmptyEnvelope(pid);
    const sections = cloneValue(env.sections || {});
    sections[name] = cloneValue(value);
    const res = writeEnvelope(pid, sections, options);
    // Keep legacy key in sync if section name is a tracked reelnode_* key
    if (res.ok && st && !isExcludedKey(name)) {
      try { rawSet(st, name, safeStringify(value)); } catch { /* ignore */ }
    }
    return res;
  }

  function syncProjectId(projectId) {
    const pid = sanitizeProjectId(projectId);
    _activeProjectId = pid;
    const st = getStorage();
    if (st) {
      try { rawSet(st, ACTIVE_PROJECT_KEY, pid); } catch { /* ignore */ }
    }
    const env = migrateAndBackfill(pid, st);
    return env;
  }

  function exportEnvelope(extraSections, projectId) {
    const pid = sanitizeProjectId(projectId || resolveCurrentProjectId());
    const env = getEnvelope(pid);
    const sections = cloneValue(env.sections || {});
    stripForbiddenSectionsInPlace(sections);
    if (extraSections && typeof extraSections === 'object') {
      Object.keys(extraSections).forEach((k) => {
        if (isForbiddenSectionKey(k)) return;
        if (extraSections[k] !== undefined) sections[k] = cloneValue(extraSections[k]);
      });
    }
    const cleanSections = stripSecretsDeep(sections);
    return {
      schemaVersion: SCHEMA_VERSION,
      revision: env.revision,
      updatedAt: new Date().toISOString(),
      projectId: pid,
      sections: cleanSections && typeof cleanSections === 'object' ? cleanSections : {},
    };
  }

  function importEnvelope(rawEnvelope, opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    if (!rawEnvelope || typeof rawEnvelope !== 'object') {
      return { ok: false, error: 'INVALID_ENVELOPE' };
    }
    const st = options.storage || getStorage();
    const pid = sanitizeProjectId(options.projectId || rawEnvelope.projectId || resolveCurrentProjectId());
    const rawSections = (rawEnvelope.sections && typeof rawEnvelope.sections === 'object') ? rawEnvelope.sections : {};
    const clonedSections = cloneValue(rawSections);
    stripForbiddenSectionsInPlace(clonedSections);
    const sections = stripSecretsDeep(clonedSections, { dropEndpoints: true }) || {};
    const res = writeEnvelope(pid, sections, { storage: st, force: options.force !== false, silent: options.silent });
    if (res.ok && st) {
      _activeProjectId = pid;
      try { rawSet(st, ACTIVE_PROJECT_KEY, pid); } catch { /* ignore */ }
      Object.keys(sections).forEach((k) => {
        if (isExcludedKey(k) || isForbiddenSectionKey(k)) return;
        try {
          if (sections[k] !== undefined && sections[k] !== null) {
            rawSet(st, k, safeStringify(sections[k]));
          }
        } catch { /* ignore */ }
      });
    }
    return res;
  }

  function getLastConflict() {
    return _lastConflict ? cloneValue(_lastConflict) : null;
  }

  function resolveConflictUseLocal(projectId) {
    const pid = sanitizeProjectId(projectId || (_lastConflict && _lastConflict.projectId) || resolveCurrentProjectId());
    if (!_lastConflict || _lastConflict.projectId !== pid) {
      return { ok: false, error: 'NO_ACTIVE_CONFLICT' };
    }
    const sections = cloneValue(_lastConflict.attemptedEnvelope.sections || {});
    return writeEnvelope(pid, sections, { force: true });
  }

  function resolveConflictUseStored(projectId) {
    const pid = sanitizeProjectId(projectId || (_lastConflict && _lastConflict.projectId) || resolveCurrentProjectId());
    const stored = readEnvelopeRaw(pid);
    if (!stored) return { ok: false, error: 'NO_STORED_ENVELOPE' };
    _lastKnownRevision.set(pid, stored.revision);
    if (_lastConflict && _lastConflict.projectId === pid) _lastConflict = null;
    const st = getStorage();
    if (st && stored.sections) {
      Object.keys(stored.sections).forEach((k) => {
        if (!isExcludedKey(k) && stored.sections[k] !== undefined && stored.sections[k] !== null) {
          try { rawSet(st, k, safeStringify(stored.sections[k])); } catch { /* ignore */ }
        }
      });
    }
    return { ok: true, envelope: stored };
  }

  function getKnownRevision(projectId) {
    const pid = sanitizeProjectId(projectId || resolveCurrentProjectId());
    if (_lastKnownRevision.has(pid)) return _lastKnownRevision.get(pid);
    const stored = readEnvelopeRaw(pid);
    return stored ? stored.revision : 0;
  }

  function setKnownRevision(rev, projectId) {
    const pid = sanitizeProjectId(projectId || resolveCurrentProjectId());
    _lastKnownRevision.set(pid, Math.max(0, Number(rev) || 0));
  }

  const api = {
    SCHEMA_VERSION,
    ENVELOPE_PREFIX,
    CONFLICT_BACKUP_PREFIX,
    SETTINGS_KEY,
    envelopeKey,
    isExcludedKey,
    isForbiddenSectionKey,
    stripSecretsDeep,
    install,
    migrateAndBackfill,
    getEnvelope,
    getSection,
    setSection,
    syncProjectId,
    exportEnvelope,
    importEnvelope,
    getLastConflict,
    resolveConflictUseLocal,
    resolveConflictUseStored,
    getKnownRevision,
    setKnownRevision,
  };

  global.ReelNodeEnvelope = api;

  // Auto-install in browser environments when localStorage is available
  try {
    if (global && global.localStorage) {
      const savedPid = global.localStorage.getItem(ACTIVE_PROJECT_KEY);
      if (savedPid) _activeProjectId = sanitizeProjectId(savedPid);
      install(global.localStorage, { projectId: _activeProjectId });
    }
  } catch { /* ignore restricted storage contexts */ }
})(typeof window !== 'undefined' ? window : globalThis);
