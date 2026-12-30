import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertSafeSegment } from './securityR2.mjs';

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readLockInfo(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed;
    return null;
  } catch {
    return null;
  }
}

/**
 * 乐观锁（ETag / If-Match）+ 原子文件锁（.lock 带过期回收），保护多端并发写入
 */
export function writeWithOptimisticLock(store, projectId, incoming, expectedRevision = null) {
  const current = store.get(projectId);
  const currentRev = Number(current.revision || 0);
  if (expectedRevision !== null && expectedRevision !== undefined && Number(expectedRevision) !== currentRev) {
    return {
      ok: false,
      status: 409,
      error: `版本冲突：当前 revision=${currentRev}，请求 If-Match=${expectedRevision}`,
      currentRevision: currentRev,
    };
  }
  const nextRev = currentRev + 1;
  store.save(projectId, { ...incoming, revision: nextRev });
  return { ok: true, status: 200, revision: nextRev, etag: `"rev-${nextRev}"` };
}

export async function withProjectLock(lockDir, projectId, fn, staleMs = 10000, opts = {}) {
  const pCheck = assertSafeSegment(String(projectId ?? ''));
  if (!pCheck.ok) {
    const err = new Error(`INVALID_PROJECT_ID: ${pCheck.error}`);
    err.statusCode = 400;
    throw err;
  }
  const resolvedLockDir = path.resolve(lockDir);
  fs.mkdirSync(resolvedLockDir, { recursive: true });
  const lockPath = path.resolve(resolvedLockDir, `${pCheck.value}.lock`);
  const rel = path.relative(resolvedLockDir, lockPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
    const err = new Error('LOCK_PATH_TRAVERSAL_BLOCKED');
    err.statusCode = 400;
    throw err;
  }
  const ownerToken = crypto.randomUUID();
  const maxWaitMs = Number.isFinite(Number(opts.maxWaitMs)) && Number(opts.maxWaitMs) > 0
    ? Number(opts.maxWaitMs)
    : 5000;

  const acquire = () => {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token: ownerToken, ts: Date.now() }), 'utf-8');
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(lockPath);
        const info = readLockInfo(lockPath);
        const lockTs = Number.isFinite(Number(info?.ts)) ? Number(info.ts) : stat.mtimeMs;
        if (Date.now() - lockTs > staleMs) {
          const hasValidPid = Number.isInteger(Number(info?.pid)) && Number(info.pid) > 0;
          // Never steal an expired lock whose owner PID is still alive.
          if (hasValidPid && isPidAlive(Number(info.pid))) {
            return false;
          }
          // Re-read immediately before unlinking to minimize reclaim races.
          const infoNow = readLockInfo(lockPath);
          const sameHolder = (!info?.token && !infoNow?.token) || (info?.token && infoNow?.token === info.token);
          if (sameHolder) {
            fs.unlinkSync(lockPath);
            return acquire();
          }
        }
      } catch { /* race */ }
      return false;
    }
  };

  const deadline = Date.now() + maxWaitMs;
  let delayMs = 15;
  while (!acquire()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const err = new Error(`项目锁获取超时：${projectId}`);
      err.code = 'LOCK_TIMEOUT';
      err.statusCode = 503;
      throw err;
    }
    const jitter = Math.floor(Math.random() * 25);
    const sleepMs = Math.min(remaining, delayMs + jitter);
    await new Promise((r) => setTimeout(r, sleepMs));
    delayMs = Math.min(120, delayMs * 2);
  }
  try {
    return await fn();
  } finally {
    try {
      const info = readLockInfo(lockPath);
      if (info?.token === ownerToken) {
        fs.unlinkSync(lockPath);
      }
    } catch { /* ignore */ }
  }
}
