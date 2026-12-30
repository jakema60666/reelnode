import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export const OFFICIAL_AI_HOSTS: Readonly<Record<'gemini' | 'openai', string>> = Object.freeze({
  gemini: 'generativelanguage.googleapis.com',
  openai: 'api.openai.com',
});

export const ALLOWED_MEDIA_INPUT_EXTS = new Set([
  '.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi',
  '.png', '.jpg', '.jpeg', '.webp',
  '.wav', '.mp3', '.m4a', '.aac', '.ogg', '.flac',
]);

const MIME_MAP: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
});

export function getMediaMimeType(filePath: string): string {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

function isInsideRootDir(candidate: string, root: string): boolean {
  const normRoot = path.resolve(root);
  const normCand = path.resolve(candidate);
  const rel = path.relative(normRoot, normCand);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Iteratively resolves symlink targets (up to `maxDepth`, cycle-safe),
 * including intermediate symlink segments when the leaf does not exist yet.
 */
function resolveSymlinkTarget(linkPath: string, maxDepth = 16): { ok: true; resolved: string; exists: boolean } | { ok: false; error: string } {
  let cur = path.resolve(linkPath);
  const seen = new Set<string>();
  for (let depth = 0; depth < maxDepth; depth += 1) {
    if (seen.has(cur)) return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
    seen.add(cur);

    let probe = cur;
    const suffixParts: string[] = [];
    let lst: fs.Stats | null = null;
    while (true) {
      try {
        lst = fs.lstatSync(probe);
        break;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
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

    if (lst && lst.isSymbolicLink()) {
      let linkTarget: string;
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

    let realBase: string;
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

export function checkSymlinkEscape(candidate: string, root: string): { ok: true; realRoot: string } | { ok: false; error: string } {
  const normRoot = path.resolve(root);
  const realRoot = fs.existsSync(normRoot) ? fs.realpathSync(normRoot) : normRoot;
  const normCand = path.resolve(candidate);
  const rel = path.relative(normRoot, normCand);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
  }
  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cur = normRoot;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(cur);
    } catch {
      break;
    }
    if (lst.isSymbolicLink()) {
      const target = resolveSymlinkTarget(cur);
      if (!target.ok) return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
      if (target.resolved !== realRoot && !isInsideRootDir(target.resolved, realRoot)) {
        return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
      }
      cur = target.resolved;
    } else {
      try {
        const realCur = fs.realpathSync(cur);
        if (realCur !== realRoot && !isInsideRootDir(realCur, realRoot)) {
          return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
        }
        cur = realCur;
      } catch {
        return { ok: false, error: 'PATH_TRAVERSAL_BLOCKED' };
      }
    }
  }
  return { ok: true, realRoot };
}

function isSafePathSegment(seg: string): boolean {
  if (!seg) return false;
  if (CONTROL_CHAR_RE.test(seg) || seg.includes('/') || seg.includes('\\')) return false;
  if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') return false;
  if (seg === '.' || seg === '..' || seg.includes('..') || seg.endsWith('.')) return false;
  const baseName = seg.split('.')[0];
  if (WINDOWS_RESERVED.test(seg) || WINDOWS_RESERVED.test(baseName)) return false;
  return true;
}

/**
 * Strictly validates `reelnode-media://` relative paths against traversal,
 * double URL encoding (`%25`), malformed encoding, backslashes, Windows drive
 * letters/UNC paths, control characters/NUL, reserved names, and symlink/realpath escape.
 */
export function resolveSafeMediaPath(allowedRoot: string, requestedRelPath: string): string | null {
  if (!allowedRoot || !requestedRelPath || typeof requestedRelPath !== 'string') return null;
  if (CONTROL_CHAR_RE.test(requestedRelPath)) return null;
  if (/%25/i.test(requestedRelPath)) return null;
  if (requestedRelPath.includes('\\')) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(requestedRelPath);
  } catch {
    return null;
  }
  if (!decoded || CONTROL_CHAR_RE.test(decoded) || decoded.includes('\\')) return null;
  // Reject UNC paths or Windows drive letters before trimming leading slashes
  if (decoded.startsWith('//') || /^[a-zA-Z]:/.test(decoded)) return null;
  const trimmed = decoded.replace(/^\/+/g, '');
  if (!trimmed || trimmed.startsWith('//') || /^[a-zA-Z]:/.test(trimmed)) return null;

  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!isSafePathSegment(seg)) return null;
  }

  const rootResolved = path.resolve(allowedRoot);
  const realRoot = fs.existsSync(rootResolved) ? fs.realpathSync(rootResolved) : rootResolved;
  const candidate = path.resolve(rootResolved, ...segments);
  if (!isInsideRootDir(candidate, rootResolved)) return null;

  const sym = checkSymlinkEscape(candidate, rootResolved);
  if (!sym.ok) return null;

  if (fs.existsSync(candidate)) {
    try {
      const realTarget = fs.realpathSync(candidate);
      if (!isInsideRootDir(realTarget, realRoot)) return null;
      return realTarget;
    } catch {
      return null;
    }
  }
  return candidate;
}

export type RangeParseResult =
  | { ok: true; start: number; end: number }
  | { ok: false; status: 416; contentRange: string };

/**
 * Strictly parses a single HTTP byte Range header.
 * Supports `bytes=start-end`, `bytes=start-`, and suffix `bytes=-N`.
 * Rejects multi-range, malformed, NaN, empty-file, or out-of-bounds ranges.
 */
export function parseByteRange(rangeHeader: string, totalSize: number): RangeParseResult {
  const size = Number(totalSize);
  const unsatisfiable = (): RangeParseResult => ({
    ok: false,
    status: 416,
    contentRange: `bytes */${Number.isFinite(size) && size >= 0 ? size : 0}`,
  });
  if (!Number.isFinite(size) || size <= 0) return unsatisfiable();
  const raw = String(rangeHeader || '').trim();
  if (!raw || raw.includes(',')) return unsatisfiable();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(raw);
  if (!match) return unsatisfiable();
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return unsatisfiable();

  let start: number;
  let end: number;
  if (!startStr && endStr) {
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

/**
 * Verifies that `candidatePath` resolves strictly inside at least one authorized
 * directory, rejecting symlinks escaping the root and checking optional extensions.
 */
export function isAuthorizedPath(
  candidatePath: string,
  authorizedDirs: string[],
  opts: { requireExists?: boolean; allowedExts?: Iterable<string> } = {},
): { ok: true; realPath: string } | { ok: false; error: string } {
  if (!candidatePath || typeof candidatePath !== 'string') {
    return { ok: false, error: 'PATH_EMPTY' };
  }
  if (CONTROL_CHAR_RE.test(candidatePath)) {
    return { ok: false, error: 'PATH_INVALID_CHARS' };
  }
  if (!Array.isArray(authorizedDirs) || authorizedDirs.length === 0) {
    return { ok: false, error: 'NO_AUTHORIZED_DIRS' };
  }
  const absCand = path.resolve(candidatePath);
  if (opts.allowedExts) {
    const ext = path.extname(absCand).toLowerCase();
    const allowedSet = new Set(Array.from(opts.allowedExts, (e) => e.toLowerCase()));
    if (!allowedSet.has(ext)) {
      return { ok: false, error: `DISALLOWED_EXTENSION: ${ext || '(none)'}` };
    }
  }

  for (const rawDir of authorizedDirs) {
    if (!rawDir || typeof rawDir !== 'string') continue;
    const normRoot = path.resolve(rawDir);
    if (!isInsideRootDir(absCand, normRoot)) continue;
    const sym = checkSymlinkEscape(absCand, normRoot);
    if (!sym.ok) return { ok: false, error: 'SYMLINK_ESCAPE_BLOCKED' };
    const realRoot = sym.realRoot;
    if (fs.existsSync(absCand)) {
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(absCand);
      } catch {
        return { ok: false, error: 'PATH_RESOLVE_FAILED' };
      }
      if (!isInsideRootDir(realTarget, realRoot)) {
        return { ok: false, error: 'SYMLINK_ESCAPE_BLOCKED' };
      }
      if (opts.requireExists) {
        let st: fs.Stats;
        try {
          st = fs.statSync(realTarget);
        } catch {
          return { ok: false, error: 'FILE_NOT_FOUND' };
        }
        if (!st.isFile()) return { ok: false, error: 'NOT_A_FILE' };
      }
      return { ok: true, realPath: realTarget };
    }
    if (opts.requireExists) {
      return { ok: false, error: 'FILE_NOT_FOUND' };
    }
    // Leaf does not exist yet: resolve parent chain to verify final target stays inside realRoot
    const target = resolveSymlinkTarget(absCand);
    if (!target.ok || !isInsideRootDir(target.resolved, realRoot)) {
      return { ok: false, error: 'SYMLINK_ESCAPE_BLOCKED' };
    }
    return { ok: true, realPath: target.resolved };
  }

  return { ok: false, error: 'PATH_OUTSIDE_AUTHORIZED_DIRS' };
}

export function isBlockedIp(rawIp: string): boolean {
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

export interface AiRequestInput {
  url: string;
  method?: string;
  body?: unknown;
  provider?: 'gemini' | 'openai' | string;
}

export type AiRequestValidation =
  | {
    ok: true;
    url: string;
    hostname: string;
    provider: 'gemini' | 'openai';
    method: 'GET' | 'POST';
    bodyString?: string;
  }
  | { ok: false; error: string };

/**
 * Validates Electron `ai:request` inputs:
 * - Only https:// URLs without userinfo.
 * - Host strictly equals generativelanguage.googleapis.com (gemini) or api.openai.com (openai).
 * - Provider must match the official host (inferred when omitted).
 * - Only GET or POST; request body capped at `maxBodyBytes`.
 */
export function validateAiRequestInput(
  req: AiRequestInput,
  opts: { maxBodyBytes?: number } = {},
): AiRequestValidation {
  if (!req || typeof req !== 'object') {
    return { ok: false, error: 'INVALID_REQUEST' };
  }
  let parsed: URL;
  try {
    parsed = new URL(String(req.url || ''));
  } catch {
    return { ok: false, error: 'INVALID_URL' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'HTTPS_REQUIRED' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URL_USERINFO_BLOCKED' };
  }
  const hostname = parsed.hostname.toLowerCase();
  let inferredProvider: 'gemini' | 'openai' | null = null;
  if (hostname === OFFICIAL_AI_HOSTS.gemini) inferredProvider = 'gemini';
  else if (hostname === OFFICIAL_AI_HOSTS.openai) inferredProvider = 'openai';

  if (!inferredProvider) {
    return { ok: false, error: `UNALLOWED_AI_HOST: ${hostname}` };
  }

  const rawProvider = req.provider !== undefined && req.provider !== null ? String(req.provider).trim().toLowerCase() : '';
  if (rawProvider && rawProvider !== 'gemini' && rawProvider !== 'openai') {
    return { ok: false, error: `UNALLOWED_AI_PROVIDER: ${rawProvider}` };
  }
  if (rawProvider && rawProvider !== inferredProvider) {
    return { ok: false, error: `PROVIDER_HOST_MISMATCH: provider=${rawProvider} host=${hostname}` };
  }
  const provider = inferredProvider;

  const method = String(req.method || 'POST').trim().toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    return { ok: false, error: `UNALLOWED_HTTP_METHOD: ${method}` };
  }

  const maxBodyBytes = Number.isFinite(Number(opts.maxBodyBytes)) && Number(opts.maxBodyBytes) > 0
    ? Number(opts.maxBodyBytes)
    : 2 * 1024 * 1024;
  let bodyString: string | undefined;
  if (req.body !== undefined && req.body !== null) {
    if (method === 'GET') {
      return { ok: false, error: 'GET_REQUEST_CANNOT_HAVE_BODY' };
    }
    try {
      bodyString = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    } catch {
      return { ok: false, error: 'INVALID_REQUEST_BODY' };
    }
    if (Buffer.byteLength(bodyString, 'utf-8') > maxBodyBytes) {
      return { ok: false, error: `REQUEST_BODY_TOO_LARGE: max=${maxBodyBytes}` };
    }
  }

  return {
    ok: true,
    url: parsed.toString(),
    hostname,
    provider,
    method,
    bodyString,
  };
}

export interface DnsRecord {
  address: string;
  family: number;
}

export async function resolveAndValidatePublicIps(
  hostname: string,
  lookupFn?: (host: string) => Promise<DnsRecord[]>,
): Promise<{ ok: true; addresses: DnsRecord[] } | { ok: false; error: string }> {
  const host = String(hostname || '').trim().toLowerCase();
  if (!host || host === 'localhost' || host === 'metadata.google.internal' || host.endsWith('.internal')) {
    return { ok: false, error: `SSRF_BLOCKED_HOST: ${host}` };
  }
  const ipFamily = net.isIP(host);
  if (ipFamily) {
    if (isBlockedIp(host)) return { ok: false, error: `SSRF_BLOCKED_IP: ${host}` };
    return { ok: true, addresses: [{ address: host, family: ipFamily }] };
  }
  const resolver = typeof lookupFn === 'function'
    ? lookupFn
    : (h: string) => dns.lookup(h, { all: true });
  try {
    const records = await resolver(host);
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, error: 'DNS_EMPTY' };
    }
    const validated: DnsRecord[] = [];
    for (const r of records) {
      if (!r?.address || isBlockedIp(r.address)) {
        return { ok: false, error: `SSRF_DNS_BLOCKED_IP: ${r?.address || 'unknown'}` };
      }
      validated.push({ address: r.address, family: r.family === 6 ? 6 : 4 });
    }
    return { ok: true, addresses: validated };
  } catch {
    return { ok: false, error: 'DNS_LOOKUP_FAILED' };
  }
}

export interface PinnedAiRequestOptions {
  apiKey?: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxBodyBytes?: number;
  lookupFn?: (host: string) => Promise<DnsRecord[]>;
}

export interface PinnedAiRequestResult {
  ok: boolean;
  status: number;
  text: string;
  error?: string;
}

/**
 * DNS-pinned HTTPS requester for official Gemini/OpenAI API hosts.
 * Rejects redirects (3xx), pins resolved public IP with Host + TLS SNI,
 * enforces timeout and streaming response size limit.
 */
export async function fetchPinnedAiRequest(
  req: AiRequestInput,
  opts: PinnedAiRequestOptions = {},
): Promise<PinnedAiRequestResult> {
  const valid = validateAiRequestInput(req, { maxBodyBytes: opts.maxBodyBytes });
  if (!valid.ok) {
    return { ok: false, status: 400, text: '', error: valid.error };
  }

  const dnsRes = await resolveAndValidatePublicIps(valid.hostname, opts.lookupFn);
  if (!dnsRes.ok) {
    return { ok: false, status: 403, text: '', error: dnsRes.error };
  }

  const pinned = dnsRes.addresses[0];
  const parsed = new URL(valid.url);
  const headers: Record<string, string> = {
    Host: parsed.host,
    'Content-Type': 'application/json',
  };
  if (opts.apiKey) {
    if (valid.provider === 'openai' && valid.hostname === OFFICIAL_AI_HOSTS.openai) {
      headers.Authorization = `Bearer ${opts.apiKey}`;
    } else if (valid.provider === 'gemini' && valid.hostname === OFFICIAL_AI_HOSTS.gemini) {
      headers['x-goog-api-key'] = opts.apiKey;
    }
  }
  if (valid.bodyString !== undefined) {
    headers['Content-Length'] = String(Buffer.byteLength(valid.bodyString, 'utf-8'));
  }

  const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
    ? Math.floor(Number(opts.timeoutMs))
    : 60000;
  const maxBytes = Number.isFinite(Number(opts.maxBytes)) && Number(opts.maxBytes) > 0
    ? Math.floor(Number(opts.maxBytes))
    : 8 * 1024 * 1024;
  const port = parsed.port ? Number(parsed.port) : 443;
  const reqPath = `${parsed.pathname}${parsed.search}`;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: PinnedAiRequestResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const httpsReq = https.request(
      {
        protocol: 'https:',
        hostname: pinned.address,
        port,
        path: reqPath,
        method: valid.method,
        headers,
        servername: valid.hostname,
        lookup: (_h, _o, cb) => cb(null, pinned.address, pinned.family),
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400) {
          res.resume();
          finish({ ok: false, status: 403, text: '', error: `REDIRECT_BLOCKED: HTTP ${status}` });
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer | string) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > maxBytes) {
            res.destroy();
            httpsReq.destroy();
            finish({ ok: false, status: 502, text: '', error: `RESPONSE_TOO_LARGE: max=${maxBytes}` });
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          finish({ ok: status >= 200 && status < 300, status, text });
        });
        res.on('error', (err) => {
          finish({ ok: false, status: 502, text: '', error: err.message });
        });
      },
    );

    httpsReq.setTimeout(timeoutMs, () => {
      httpsReq.destroy();
      finish({ ok: false, status: 504, text: '', error: `UPSTREAM_TIMEOUT: ${timeoutMs}ms` });
    });

    httpsReq.on('error', (err) => {
      finish({ ok: false, status: 502, text: '', error: err.message });
    });

    if (valid.bodyString !== undefined) {
      httpsReq.write(valid.bodyString);
    }
    httpsReq.end();
  });
}

export interface RenderMp4Request {
  inputs: string[];
  outputPath: string;
  width?: number;
  height?: number;
  fps?: number;
  crf?: number;
}

export type RenderMp4Validation =
  | {
    ok: true;
    inputs: string[];
    outputPath: string;
    width: number;
    height: number;
    fps: number;
    crf: number;
    ffmpegArgs: string[];
  }
  | { ok: false; error: string };

/**
 * Validates structured `export:renderMp4` requests and builds a safe concat
 * re-encode FFmpeg argv array. Rejects legacy raw `args` arrays explicitly.
 */
export function validateRenderMp4Request(
  reqOrLegacyArgs: unknown,
  authorizedDirs: string[],
  legacyOutputPath?: unknown,
): RenderMp4Validation {
  if (Array.isArray(reqOrLegacyArgs) || legacyOutputPath !== undefined) {
    return {
      ok: false,
      error: 'LEGACY_RENDER_ARGS_REJECTED: 禁止透传任意 FFmpeg args；请迁移为结构化参数 { inputs, outputPath, width?, height?, fps?, crf? }。',
    };
  }
  if (!reqOrLegacyArgs || typeof reqOrLegacyArgs !== 'object') {
    return { ok: false, error: 'INVALID_RENDER_REQUEST' };
  }
  const req = reqOrLegacyArgs as Record<string, unknown>;
  if ('args' in req) {
    return {
      ok: false,
      error: 'RAW_FFMPEG_ARGS_FORBIDDEN: 禁止传入 args 字段；请使用结构化参数 { inputs, outputPath, width?, height?, fps?, crf? }。',
    };
  }
  if (!Array.isArray(req.inputs) || req.inputs.length === 0) {
    return { ok: false, error: 'RENDER_INPUTS_REQUIRED' };
  }
  if (req.inputs.length > 64) {
    return { ok: false, error: 'RENDER_INPUTS_TOO_MANY' };
  }

  const verifiedInputs: string[] = [];
  for (let i = 0; i < req.inputs.length; i += 1) {
    const raw = req.inputs[i];
    if (typeof raw !== 'string' || !raw.trim()) {
      return { ok: false, error: `INVALID_INPUT_AT_${i}` };
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('-') || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
      return { ok: false, error: `UNSAFE_INPUT_AT_${i}: 禁止选项前缀或协议串` };
    }
    const checked = isAuthorizedPath(trimmed, authorizedDirs, {
      requireExists: true,
      allowedExts: ALLOWED_MEDIA_INPUT_EXTS,
    });
    if (!checked.ok) {
      return { ok: false, error: `INPUT_NOT_AUTHORIZED_AT_${i}: ${checked.error}` };
    }
    verifiedInputs.push(checked.realPath);
  }

  const rawOutput = typeof req.outputPath === 'string' ? req.outputPath.trim() : '';
  if (!rawOutput || rawOutput.startsWith('-')) {
    return { ok: false, error: 'INVALID_OUTPUT_PATH' };
  }
  const outChecked = isAuthorizedPath(rawOutput, authorizedDirs, {
    requireExists: false,
    allowedExts: ['.mp4'],
  });
  if (!outChecked.ok) {
    return { ok: false, error: `OUTPUT_NOT_AUTHORIZED: ${outChecked.error}` };
  }

  const width = req.width === undefined ? 1280 : Number(req.width);
  const height = req.height === undefined ? 720 : Number(req.height);
  const fps = req.fps === undefined ? 24 : Number(req.fps);
  const crf = req.crf === undefined ? 23 : Number(req.crf);

  if (!Number.isInteger(width) || width < 64 || width > 4096 || width % 2 !== 0) {
    return { ok: false, error: 'INVALID_WIDTH: 须为 64..4096 的偶数' };
  }
  if (!Number.isInteger(height) || height < 64 || height > 4096 || height % 2 !== 0) {
    return { ok: false, error: 'INVALID_HEIGHT: 须为 64..4096 的偶数' };
  }
  if (!Number.isFinite(fps) || fps < 1 || fps > 120) {
    return { ok: false, error: 'INVALID_FPS: 须为 1..120' };
  }
  if (!Number.isFinite(crf) || crf < 0 || crf > 51) {
    return { ok: false, error: 'INVALID_CRF: 须为 0..51' };
  }

  const args: string[] = ['-hide_banner', '-y'];
  for (const inp of verifiedInputs) {
    args.push('-i', inp);
  }

  const filterParts: string[] = [];
  const concatInputs: string[] = [];
  for (let i = 0; i < verifiedInputs.length; i += 1) {
    filterParts.push(
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}]`,
    );
    concatInputs.push(`[v${i}]`);
  }
  filterParts.push(`${concatInputs.join('')}concat=n=${verifiedInputs.length}:v=1:a=0[vout]`);

  args.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '[vout]',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', String(crf),
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-movflags', '+faststart',
    outChecked.realPath,
  );

  return {
    ok: true,
    inputs: verifiedInputs,
    outputPath: outChecked.realPath,
    width,
    height,
    fps,
    crf,
    ffmpegArgs: args,
  };
}

/**
 * Async atomic file write matching server standard:
 * UUID temp file opened with O_EXCL ('wx'), mode 0600, fsync, rename,
 * best-effort parent directory fsync, and temp cleanup on failure.
 */
export async function atomicWriteFile(filePath: string, data: string, mode = 0o600): Promise<void> {
  const target = path.resolve(filePath);
  const dir = path.dirname(target);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(target)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let handle: fsp.FileHandle | null = null;
  let renamed = false;
  try {
    handle = await fsp.open(tmpPath, 'wx', mode);
    await handle.writeFile(data, 'utf-8');
    await handle.sync();
    await handle.close();
    handle = null;
    await fsp.rename(tmpPath, target);
    renamed = true;
    try {
      const dirHandle = await fsp.open(dir, 'r');
      try {
        await dirHandle.sync();
      } finally {
        await dirHandle.close();
      }
    } catch {
      // Directory fsync may fail on some filesystems/platforms.
    }
  } finally {
    if (handle) {
      try { await handle.close(); } catch { /* ignore */ }
    }
    if (!renamed) {
      try { await fsp.unlink(tmpPath); } catch { /* ignore */ }
    }
  }
}

export interface NavigationPolicyOptions {
  allowedOrigins?: Iterable<string>;
  allowedFileRoots?: Iterable<string>;
}

/**
 * Strict navigation guard for BrowserWindow `will-navigate`:
 * - `http:` / `https:` must match an allowed origin by exact `URL.origin` (no prefix bypass).
 * - `file:` must resolve inside an allowed packaged app root (symlink/realpath checked).
 * - All other schemes and malformed URLs are denied.
 */
export function isAllowedNavigationUrl(targetUrl: string, opts: NavigationPolicyOptions = {}): boolean {
  if (!targetUrl || typeof targetUrl !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    const allowed = new Set<string>();
    for (const raw of opts.allowedOrigins || []) {
      const trimmed = String(raw || '').trim();
      if (!trimmed) continue;
      try {
        const u = new URL(trimmed);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          allowed.add(u.origin.toLowerCase());
        }
      } catch {
        // ignore invalid configured origin
      }
    }
    return allowed.has(parsed.origin.toLowerCase());
  }

  if (parsed.protocol === 'file:') {
    if (!opts.allowedFileRoots) return false;
    let filePath: string;
    try {
      filePath = fileURLToPath(parsed);
    } catch {
      return false;
    }
    if (!filePath || CONTROL_CHAR_RE.test(filePath)) return false;
    const absCand = path.resolve(filePath);
    for (const rawRoot of opts.allowedFileRoots) {
      const rootStr = String(rawRoot || '').trim();
      if (!rootStr) continue;
      const normRoot = path.resolve(rootStr);
      if (!isInsideRootDir(absCand, normRoot)) continue;
      const sym = checkSymlinkEscape(absCand, normRoot);
      if (!sym.ok) continue;
      if (fs.existsSync(absCand)) {
        try {
          const realTarget = fs.realpathSync(absCand);
          if (isInsideRootDir(realTarget, sym.realRoot)) return true;
        } catch {
          return false;
        }
      } else {
        const target = resolveSymlinkTarget(absCand);
        if (target.ok && isInsideRootDir(target.resolved, sym.realRoot)) return true;
      }
    }
    return false;
  }

  return false;
}
