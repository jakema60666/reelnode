import path from 'node:path';

/**
 * 校验 reelnode-media:// 自定义协议请求的本地文件路径是否严格位于授权项目目录内（防止路径穿越）
 */
export function resolveSafeMediaPath(allowedRoot: string, requestedRelPath: string): string | null {
  if (!allowedRoot || !requestedRelPath) return null;
  const decoded = decodeURIComponent(requestedRelPath).replace(/^\/+/g, '');
  if (decoded.includes('\0')) return null;
  const rootResolved = path.resolve(allowedRoot);
  const targetResolved = path.resolve(rootResolved, decoded);
  const rel = path.relative(rootResolved, targetResolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return targetResolved;
}
