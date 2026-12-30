import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';

const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

export function assertSafeSegment(seg) {
  if (!seg || typeof seg !== 'string') return { ok: false, error: '路径段不能为空' };
  if (/%25/i.test(seg)) return { ok: false, error: '禁止双重 URL 编码' };
  let decoded;
  try { decoded = decodeURIComponent(seg); } catch { return { ok: false, error: 'URL 编码无效' }; }
  if (!decoded || decoded.includes('\0') || decoded.includes('\r') || decoded.includes('\n') || decoded.includes('/') || decoded.includes('\\')) {
    return { ok: false, error: '路径段包含非法字符' };
  }
  if (decoded === '__proto__' || decoded === 'constructor' || decoded === 'prototype') {
    return { ok: false, error: `禁止保留原型属性名：${decoded}` };
  }
  if (decoded === '.' || decoded === '..' || decoded.includes('..') || decoded.endsWith('.')) {
    return { ok: false, error: '禁止路径穿越或尾随句点' };
  }
  const baseName = decoded.split('.')[0];
  if (WINDOWS_RESERVED.test(decoded) || WINDOWS_RESERVED.test(baseName)) {
    return { ok: false, error: `禁止 Windows 保留文件名：${decoded}` };
  }
  return { ok: true, value: decoded };
}

function isInsideRootDir(candidate, root) {
  const normRoot = path.resolve(root);
  const normCand = path.resolve(candidate);
  const rel = path.relative(normRoot, normCand);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolves a symlink target iteratively (up to `maxDepth` hops, detecting cycles).
 * Also inspects intermediate symlink segments when the leaf does not yet exist.
 */
export function resolveSymlinkTarget(linkPath, maxDepth = 16) {
  let cur = path.resolve(linkPath);
  const seen = new Set();
  for (let depth = 0; depth < maxDepth; depth += 1) {
    if (seen.has(cur)) return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
    seen.add(cur);

    let probe = cur;
    const suffixParts = [];
    let lst = null;
    while (true) {
      try {
        lst = fs.lstatSync(probe);
        break;
      } catch (err) {
        if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
          return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
        }
        const parent = path.dirname(probe);
        if (parent === probe) {
          return { ok: true, resolved: cur, exists: false };
        }
        suffixParts.unshift(path.basename(probe));
        probe = parent;
      }
    }

    if (lst.isSymbolicLink()) {
      let linkTarget;
      try {
        linkTarget = fs.readlinkSync(probe);
      } catch {
        return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
      }
      const resolvedLink = path.isAbsolute(linkTarget)
        ? path.resolve(linkTarget)
        : path.resolve(path.dirname(probe), linkTarget);
      cur = suffixParts.length > 0 ? path.join(resolvedLink, ...suffixParts) : resolvedLink;
      continue;
    }

    let realBase;
    try {
      realBase = fs.realpathSync(probe);
    } catch {
      realBase = probe;
    }
    const resolved = suffixParts.length > 0 ? path.join(realBase, ...suffixParts) : realBase;
    return { ok: true, resolved, exists: suffixParts.length === 0 };
  }
  return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
}

/**
 * Verifies every segment of `candidate` relative to `root` using `lstatSync`
 * so both existing and dangling symlinks escaping `root` are rejected.
 */
export function checkSymlinkEscape(candidate, root) {
  const normRoot = path.resolve(root);
  const realRoot = fs.existsSync(normRoot) ? fs.realpathSync(normRoot) : normRoot;
  const normCand = path.resolve(candidate);
  const rel = path.relative(normRoot, normCand);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cur = normRoot;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    let lst;
    try {
      lst = fs.lstatSync(cur);
    } catch {
      // Remaining segments do not exist yet; parent chain is already verified inside realRoot.
      break;
    }
    if (lst.isSymbolicLink()) {
      const target = resolveSymlinkTarget(cur);
      if (!target.ok) {
        return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
      }
      if (target.resolved !== realRoot && !isInsideRootDir(target.resolved, realRoot)) {
        return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
      }
      cur = target.resolved;
    } else {
      try {
        const realCur = fs.realpathSync(cur);
        if (realCur !== realRoot && !isInsideRootDir(realCur, realRoot)) {
          return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
        }
        cur = realCur;
      } catch {
        return { ok: false, status: 403, error: 'PATH_TRAVERSAL_BLOCKED' };
      }
    }
  }
  return { ok: true, realRoot };
}

export function resolveSafeMediaRealpath(dataDir, projectId, relFile) {
  const pCheck = assertSafeSegment(projectId);
  if (!pCheck.ok) return { ok: false, error: pCheck.error };
  const parts = String(relFile || '').split('/');
  if (parts.length === 0) return { ok: false, error: '文件名为空' };
  const safeParts = [];
  for (const part of parts) {
    const chk = assertSafeSegment(part);
    if (!chk.ok) return { ok: false, error: chk.error };
    safeParts.push(chk.value);
  }
  const projectRoot = path.resolve(dataDir, 'projects', pCheck.value);
  const mediaRoot = path.resolve(projectRoot, 'media');
  const rootSym = checkSymlinkEscape(mediaRoot, projectRoot);
  if (!rootSym.ok) {
    return { ok: false, error: '检测到符号链接越界，已拦截' };
  }
  const candidate = path.resolve(mediaRoot, ...safeParts);
  const realRoot = fs.existsSync(mediaRoot) ? fs.realpathSync(mediaRoot) : mediaRoot;
  if (!candidate.startsWith(mediaRoot + path.sep)) {
    return { ok: false, error: '越界路径被拦截' };
  }
  const sym = checkSymlinkEscape(candidate, mediaRoot);
  if (!sym.ok) {
    return { ok: false, error: '检测到符号链接越界，已拦截' };
  }
  if (fs.existsSync(candidate)) {
    const realTarget = fs.realpathSync(candidate);
    if (!realTarget.startsWith(realRoot + path.sep)) {
      return { ok: false, error: '检测到符号链接越界，已拦截' };
    }
    return { ok: true, path: realTarget };
  }
  return { ok: true, path: candidate };
}

export function isLoopbackLiteralIp(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  if (!ip) return false;
  if (net.isIPv4(ip)) {
    return Number(ip.split('.')[0]) === 127;
  }
  if (net.isIPv6(ip)) {
    return ip === '::1';
  }
  return false;
}

export function resolveTrustedMediaBinary(candidate, kind = 'ffmpeg') {
  const isProbe = kind === 'ffprobe';
  const envRaw = isProbe ? process.env.FFPROBE_PATH : process.env.FFMPEG_PATH;
  const envBin = typeof envRaw === 'string' ? envRaw.trim() : '';
  const defaultName = isProbe ? 'ffprobe' : 'ffmpeg';
  const fallback = envBin || defaultName;
  if (candidate === undefined || candidate === null || candidate === '') {
    return fallback;
  }
  const raw = String(candidate).trim();
  if (!raw || raw.includes('\0') || /[\r\n]/.test(raw)) {
    return fallback;
  }
  if (envBin && raw === envBin) {
    return envBin;
  }
  if (raw === defaultName || raw === `${defaultName}.exe`) {
    return raw;
  }
  return fallback;
}

export function hasUntrustedExplicitBinary(candidate, kind = 'ffmpeg') {
  if (candidate === undefined || candidate === null || candidate === '') return false;
  const raw = String(candidate).trim();
  if (!raw) return false;
  const isProbe = kind === 'ffprobe';
  const envRaw = isProbe ? process.env.FFPROBE_PATH : process.env.FFMPEG_PATH;
  const envBin = typeof envRaw === 'string' ? envRaw.trim() : '';
  const defaultName = isProbe ? 'ffprobe' : 'ffmpeg';
  return !(envBin && raw === envBin) && raw !== defaultName && raw !== `${defaultName}.exe`;
}

export function isBlockedIp(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice(7);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      ip = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    } else {
      ip = tail;
    }
  }
  if (ip === '::1' || ip === '::' || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export function assertSafeOutboundUrl(rawUrl, allowHosts = null) {
  let parsed;
  try { parsed = new URL(String(rawUrl || '')); } catch { return { ok: false, error: '无效的 URL' }; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: '仅允许 http/https 协议' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'SSRF 拦截：禁止 URL 包含 userinfo (@) 认证信息' };
  }
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (host === 'localhost' || host === 'metadata.google.internal' || host.endsWith('.internal')) {
    return { ok: false, error: `SSRF 拦截：禁止访问内部主机 ${host}` };
  }
  if (net.isIP(host) && isBlockedIp(host)) {
    return { ok: false, error: `SSRF 拦截：禁止访问内网或回环 IP ${host}` };
  }
  if (Array.isArray(allowHosts) && allowHosts.length > 0) {
    const allowed = allowHosts.map((h) => h.toLowerCase());
    if (!allowed.includes(host)) {
      return { ok: false, error: `主机不在允许名单中：${host}` };
    }
  }
  return { ok: true, url: parsed.toString(), hostname: host };
}

export async function assertSafeOutboundUrlWithDns(rawUrl, allowHosts = null, opts = {}) {
  const basic = assertSafeOutboundUrl(rawUrl, allowHosts);
  if (!basic.ok) return basic;
  const ipFamily = net.isIP(basic.hostname);
  if (ipFamily) {
    return { ...basic, addresses: [{ address: basic.hostname, family: ipFamily }] };
  }
  const lookupFn = typeof opts.lookupFn === 'function'
    ? opts.lookupFn
    : (h) => dns.lookup(h, { all: true });
  try {
    const records = await lookupFn(basic.hostname);
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, error: 'DNS 解析结果为空' };
    }
    const addresses = [];
    for (const r of records) {
      const addr = typeof r === 'string' ? r : r?.address;
      if (!addr || isBlockedIp(addr)) {
        return { ok: false, error: `DNS 解析至受限内网 IP（${addr || 'unknown'}），已拦截` };
      }
      const fam = (typeof r === 'object' && (r.family === 4 || r.family === 6)) ? r.family : (net.isIP(addr) || 4);
      addresses.push({ address: addr, family: fam });
    }
    return { ...basic, addresses };
  } catch {
    return { ok: false, error: 'DNS 解析失败' };
  }
}

/**
 * Reads a Node Readable stream enforcing a strict maximum byte limit.
 * Destroys the stream immediately upon exceeding `maxBytes`.
 */
export function readStreamWithLimit(stream, maxBytes = 8 * 1024 * 1024) {
  const limit = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0 ? Math.floor(Number(maxBytes)) : 8 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (typeof stream.destroy === 'function') stream.destroy();
      reject(err);
    };
    stream.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > limit) {
        const err = new Error(`RESPONSE_TOO_LARGE: 响应体超过上限 ${limit} 字节`);
        err.code = 'RESPONSE_TOO_LARGE';
        err.statusCode = 502;
        fail(err);
        return;
      }
      chunks.push(buf);
    });
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      const buffer = Buffer.concat(chunks);
      resolve({ buffer, text: buffer.toString('utf-8'), bytes: buffer.length });
    });
    stream.on('error', (err) => fail(err));
    stream.on('aborted', () => {
      const err = new Error('UPSTREAM_ABORTED: 上游响应中断');
      err.code = 'UPSTREAM_ABORTED';
      err.statusCode = 502;
      fail(err);
    });
  });
}

/**
 * DNS-pinned HTTP/HTTPS outbound request:
 * - Resolves DNS once and rejects if ANY returned IP is private/internal/loopback.
 * - Connects directly to the validated IP (preventing DNS rebinding TOCTOU).
 * - Preserves original `Host` header and TLS `servername` (SNI).
 * - Never follows redirects (returns 3xx status to caller for explicit rejection).
 * - Enforces request timeout and streaming response byte limit.
 */
export async function fetchPinnedSafeUrl(rawUrl, opts = {}) {
  const {
    method = 'GET',
    headers = {},
    body = undefined,
    timeoutMs = 60000,
    maxBytes = 8 * 1024 * 1024,
    allowHosts = null,
    requireHttps = false,
    lookupFn = null,
  } = opts;

  const check = await assertSafeOutboundUrlWithDns(rawUrl, allowHosts, { lookupFn });
  if (!check.ok) {
    const err = new Error(check.error);
    err.code = 'SSRF_BLOCKED';
    err.statusCode = 403;
    throw err;
  }

  const parsed = new URL(check.url);
  if (requireHttps && parsed.protocol !== 'https:') {
    const err = new Error('仅允许 https 协议');
    err.code = 'SSRF_BLOCKED';
    err.statusCode = 403;
    throw err;
  }

  const upperMethod = String(method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'HEAD'].includes(upperMethod)) {
    const err = new Error(`不支持的请求方法：${upperMethod}`);
    err.code = 'METHOD_NOT_ALLOWED';
    err.statusCode = 400;
    throw err;
  }

  const pinned = check.addresses[0];
  const isHttps = parsed.protocol === 'https:';
  const transport = isHttps ? https : http;
  const payload = body === undefined || body === null
    ? undefined
    : (Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body));

  const reqHeaders = { ...headers, Host: parsed.host };
  if (payload !== undefined && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
    reqHeaders['Content-Length'] = String(Buffer.byteLength(payload));
  }

  const effTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Math.floor(Number(timeoutMs)) : 60000;
  const port = parsed.port ? Number(parsed.port) : (isHttps ? 443 : 80);
  const reqPath = `${parsed.pathname}${parsed.search}`;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const reqOpts = {
      protocol: parsed.protocol,
      hostname: pinned.address,
      port,
      path: reqPath,
      method: upperMethod,
      headers: reqHeaders,
      lookup: (_h, _o, cb) => cb(null, pinned.address, pinned.family),
      ...(isHttps && !net.isIP(check.hostname) ? { servername: check.hostname } : {}),
    };

    const req = transport.request(reqOpts, (res) => {
      const status = res.statusCode || 0;
      const respHeaders = res.headers || {};
      if (status >= 300 && status < 400) {
        res.resume();
        if (settled) return;
        settled = true;
        resolve({
          ok: false,
          status,
          headers: respHeaders,
          buffer: Buffer.alloc(0),
          text: '',
          redirected: true,
        });
        return;
      }
      readStreamWithLimit(res, maxBytes)
        .then(({ buffer, text }) => {
          if (settled) return;
          settled = true;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            headers: respHeaders,
            buffer,
            text,
            redirected: false,
          });
        })
        .catch((err) => {
          req.destroy();
          finishErr(err);
        });
    });

    req.setTimeout(effTimeout, () => {
      const err = new Error(`UPSTREAM_TIMEOUT: 上游请求超时（${effTimeout}ms）`);
      err.code = 'UPSTREAM_TIMEOUT';
      err.statusCode = 504;
      req.destroy(err);
      finishErr(err);
    });

    req.on('error', (err) => {
      if (!err.statusCode) err.statusCode = 502;
      finishErr(err);
    });

    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

export function shouldAttachGeminiKey(targetUrl, extraAllowedHosts = []) {
  try {
    const host = new URL(String(targetUrl || '')).hostname.toLowerCase();
    if (host === 'generativelanguage.googleapis.com') return true;
    return extraAllowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean).includes(host);
  } catch {
    return false;
  }
}

export function verifyTokenSha256(candidate, expected) {
  if (!candidate || !expected) return false;
  const h1 = crypto.createHash('sha256').update(String(candidate)).digest();
  const h2 = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(h1, h2);
}

export function escapeSrtPathForFfmpeg(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

export class RingBuffer64K {
  constructor(maxBytes = 65536) {
    this.maxBytes = maxBytes;
    this.buf = '';
  }
  append(chunk) {
    this.buf += String(chunk || '');
    if (this.buf.length > this.maxBytes) {
      this.buf = this.buf.slice(this.buf.length - this.maxBytes);
    }
  }
  toString() {
    return this.buf;
  }
}

/**
 * Atomic file write: unique UUID temp file created with O_EXCL ('wx'), mode 0600,
 * file fsync, atomic rename, best-effort parent directory fsync, and cleanup on error.
 */
export function writeFileAtomicSync(filePath, content, opts = {}) {
  const target = path.resolve(String(filePath));
  const dir = path.dirname(target);
  const mode = Number.isInteger(opts.mode) ? opts.mode : 0o600;
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd = null;
  let renamed = false;
  try {
    fd = fs.openSync(tmp, 'wx', mode);
    if (Buffer.isBuffer(content)) {
      let offset = 0;
      while (offset < content.length) {
        offset += fs.writeSync(fd, content, offset, content.length - offset);
      }
    } else {
      fs.writeFileSync(fd, String(content), 'utf-8');
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, target);
    renamed = true;
    try {
      const dirFd = fs.openSync(dir, 'r');
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // Directory fsync is unsupported on some filesystems/platforms (e.g. Windows).
    }
    return target;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    if (!renamed) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  }
}

export function writeJsonAtomicSync(filePath, data, opts = {}) {
  const spaces = Number.isInteger(opts.spaces) ? opts.spaces : 2;
  return writeFileAtomicSync(filePath, JSON.stringify(data, null, spaces), opts);
}

/**
 * Strict JSON reader: NEVER silently returns empty state on corruption.
 * Backs up corrupt files to `<filePath>.corrupt.<ts>` and throws an Error with `code='CORRUPT_JSON'`.
 */
export function readJsonStrictSync(filePath) {
  const target = path.resolve(String(filePath));
  const raw = fs.readFileSync(target, 'utf-8');
  try {
    return JSON.parse(raw);
  } catch (parseErr) {
    const backupPath = `${target}.corrupt.${Date.now()}.${crypto.randomBytes(2).toString('hex')}`;
    try {
      fs.copyFileSync(target, backupPath);
    } catch {
      // best effort backup; still throw explicit error below
    }
    const err = new Error(`CORRUPT_JSON: ${path.basename(target)} 解析失败（已备份至 ${path.basename(backupPath)}）`);
    err.code = 'CORRUPT_JSON';
    err.statusCode = 500;
    err.filePath = target;
    err.backupPath = backupPath;
    err.cause = parseErr;
    throw err;
  }
}

const MIME_MAP = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
});

export function getMimeType(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

/**
 * Strictly parses a single HTTP Range header.
 * Supports `bytes=start-end`, `bytes=start-`, and suffix `bytes=-N`.
 * Rejects multi-range, malformed, NaN, empty-file, or out-of-bounds ranges with 416.
 */
export function parseHttpRange(rangeHeader, totalSize) {
  const size = Number(totalSize);
  const unsatisfiable = () => ({ ok: false, status: 416, contentRange: `bytes */${Number.isFinite(size) && size >= 0 ? size : 0}` });
  if (!Number.isFinite(size) || size <= 0) return unsatisfiable();
  const raw = String(rangeHeader || '').trim();
  if (!raw || raw.includes(',')) return unsatisfiable();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(raw);
  if (!match) return unsatisfiable();
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return unsatisfiable();

  let start;
  let end;
  if (!startStr && endStr) {
    // Suffix byte range: last N bytes
    const suffixLen = Number(endStr);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return unsatisfiable();
    start = Math.max(0, size - suffixLen);
    end = size - 1;
  } else if (startStr && !endStr) {
    start = Number(startStr);
    end = size - 1;
  } else {
    start = Number(startStr);
    end = Number(endStr);
    if (!Number.isInteger(end) || end < 0) return unsatisfiable();
    end = Math.min(end, size - 1);
  }
  if (!Number.isInteger(start) || start < 0 || start >= size || start > end) {
    return unsatisfiable();
  }
  return { ok: true, start, end };
}

export function parseOriginAllowlist(raw) {
  const out = new Set();
  for (const part of String(raw || '').split(',')) {
    const t = part.trim();
    if (!t || t === '*') continue;
    try {
      const u = new URL(t);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        out.add(u.origin.toLowerCase());
      }
    } catch {
      // ignore invalid origin entries
    }
  }
  return out;
}

export function isTrustedLoopbackOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
  } catch {
    return false;
  }
}

export function resolveCorsOrigin(origin, allowlist = null) {
  if (!origin || typeof origin !== 'string') return null;
  let normalized;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    normalized = u.origin.toLowerCase();
  } catch {
    return null;
  }
  if (isTrustedLoopbackOrigin(normalized)) return normalized;
  if (allowlist instanceof Set && allowlist.has(normalized)) return normalized;
  if (Array.isArray(allowlist) && allowlist.map((x) => String(x).toLowerCase()).includes(normalized)) return normalized;
  return null;
}

export function isTrustedHostHeader(hostHeader, extraTrustedHosts = []) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return false;
  let hostOnly = raw;
  if (raw.startsWith('[')) {
    const closeIdx = raw.indexOf(']');
    if (closeIdx === -1) return false;
    hostOnly = raw.slice(1, closeIdx);
  } else {
    const colonIdx = raw.indexOf(':');
    if (colonIdx !== -1) hostOnly = raw.slice(0, colonIdx);
  }
  if (hostOnly === '127.0.0.1' || hostOnly === 'localhost' || hostOnly === '::1') return true;
  if (Array.isArray(extraTrustedHosts)) {
    for (const h of extraTrustedHosts) {
      const clean = String(h || '').trim().toLowerCase();
      if (clean && (hostOnly === clean || raw === clean)) return true;
    }
  }
  return false;
}
