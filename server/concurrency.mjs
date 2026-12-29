import fs from 'node:fs';
import path from 'node:path';
import { assertSafeSegment } from './securityR2.mjs';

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

export async function withProjectLock(lockDir, projectId, fn, staleMs = 10000) {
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
  const acquire = () => {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
      fs.closeSync(fd);
      return true;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          return acquire();
        }
      } catch { /* race */ }
      return false;
    }
  };
  let attempts = 0;
  while (!acquire()) {
    if (++attempts > 25) throw new Error(`项目锁获取超时：${projectId}`);
    await new Promise((r) => setTimeout(r, 20));
  }
  try {
    return await fn();
  } finally {
    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
  }
}
