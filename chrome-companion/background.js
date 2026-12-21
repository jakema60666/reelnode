export const ALLOWED_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm', '.wav',
]);

export const ONE_SHOT_TTL_MS = 10 * 60 * 1000;
export const STORAGE_KEY = 'reelnodePendingDownload';
const WINDOWS_RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

function sanitizeSegment(raw, fallback) {
  const s = String(raw || '').trim();
  if (!s) return { ok: false, error: 'EMPTY_SEGMENT' };
  if (s.includes('\0') || s.includes('/') || s.includes('\\') || s.includes('..')) {
    return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  const cleaned = s.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+|_+$/g, '');
  if (!cleaned) return { ok: false, error: 'INVALID_SEGMENT' };
  const base = cleaned.split('.')[0];
  if (WINDOWS_RESERVED_RE.test(cleaned) || WINDOWS_RESERVED_RE.test(base)) {
    return { ok: false, error: 'WINDOWS_RESERVED_NAME' };
  }
  return { ok: true, value: cleaned.slice(0, 64) || fallback };
}

export function sanitizeInboxFilename({ nodeId, jobId, ext }) {
  const nodeCheck = sanitizeSegment(nodeId, 'node');
  if (!nodeCheck.ok) return nodeCheck;

  const jobCheck = sanitizeSegment(jobId, 'wb_job');
  if (!jobCheck.ok) return jobCheck;

  const rawExt = String(ext || '').trim().toLowerCase();
  const normalizedExt = rawExt.startsWith('.') ? rawExt : `.${rawExt}`;
  if (!ALLOWED_EXTS.has(normalizedExt)) {
    return { ok: false, error: 'DISALLOWED_EXT' };
  }

  const filename = `reelnode-inbox/${nodeCheck.value}__${jobCheck.value}${normalizedExt}`;
  return { ok: true, filename };
}

export function parseExpectedFilename(expectedFilename) {
  const raw = String(expectedFilename || '').trim();
  if (!raw || raw.includes('\0') || raw.includes('..') || raw.includes('/') || raw.includes('\\')) {
    return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  const dotIdx = raw.lastIndexOf('.');
  if (dotIdx <= 0) return { ok: false, error: 'MISSING_EXT' };
  const base = raw.slice(0, dotIdx);
  const ext = raw.slice(dotIdx).toLowerCase();
  const sepIdx = base.indexOf('__');
  if (sepIdx <= 0) return { ok: false, error: 'INVALID_EXPECTED_PATTERN' };
  const nodeId = base.slice(0, sepIdx);
  const jobId = base.slice(sepIdx + 2);
  return sanitizeInboxFilename({ nodeId, jobId, ext });
}

export function isExpiredMapping(mapping, nowMs = Date.now()) {
  if (!mapping || typeof mapping !== 'object') return true;
  if (typeof mapping.expiresAt !== 'number' || !Number.isFinite(mapping.expiresAt)) return true;
  return nowMs >= mapping.expiresAt;
}

export function createPendingMapping({ nodeId, jobId, ext }, nowMs = Date.now(), ttlMs = ONE_SHOT_TTL_MS) {
  const checked = sanitizeInboxFilename({ nodeId, jobId, ext });
  if (!checked.ok) return checked;
  return {
    ok: true,
    mapping: {
      filename: checked.filename,
      createdAt: nowMs,
      expiresAt: nowMs + ttlMs,
    },
  };
}

export async function consumeDownloadMapping(storageArea, nowMs = Date.now()) {
  const data = await storageArea.get(STORAGE_KEY);
  const mapping = data ? data[STORAGE_KEY] : null;
  if (!mapping) return null;
  await storageArea.remove(STORAGE_KEY);
  if (isExpiredMapping(mapping, nowMs)) return null;
  return mapping.filename;
}

if (typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((_item, suggest) => {
    consumeDownloadMapping(chrome.storage.local)
      .then((filename) => {
        if (filename) {
          suggest({ filename, conflictAction: 'uniquify' });
        } else {
          suggest();
        }
      })
      .catch(() => suggest());
    return true;
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== 'SET_NEXT_DOWNLOAD') return false;
    const result = message.expectedFilename
      ? parseExpectedFilename(message.expectedFilename)
      : sanitizeInboxFilename({ nodeId: message.nodeId, jobId: message.jobId, ext: message.ext });

    if (!result.ok) {
      sendResponse({ ok: false, error: result.error });
      return false;
    }

    const nowMs = Date.now();
    const mapping = {
      filename: result.filename,
      createdAt: nowMs,
      expiresAt: nowMs + ONE_SHOT_TTL_MS,
    };

    chrome.storage.local
      .set({ [STORAGE_KEY]: mapping })
      .then(() => sendResponse({ ok: true, filename: mapping.filename, expiresAt: mapping.expiresAt }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || 'STORAGE_ERROR') }));
    return true;
  });
}
