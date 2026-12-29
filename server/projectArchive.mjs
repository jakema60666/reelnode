/**
 * ReelNode — Single-project self-contained archive package (`reelnode.project.archive/v1`).
 *
 * Zero new dependencies: implements a minimal, spec-compliant ZIP32 writer & reader
 * supporting method 0 (STORE) and method 8 (DEFLATE) using Node built-in `zlib`, `crypto`,
 * `fs`, `path`, and `stream`.
 *
 * Export streams media files in fixed-size chunks using GPBF bit 3 (data descriptor),
 * computing CRC32 and SHA-256 on the fly so large media never needs to be buffered
 * fully into memory (subject to ZIP32 4 GiB per-entry / archive offset ceiling).
 *
 * Import performs:
 *   1. Pre-extraction ZIP validation (zip-slip, absolute paths, `..`, backslashes,
 *      symlinks, special files, encrypted entries, duplicates, decompression limits).
 *   2. Manifest format/version check (`reelnode.project.archive/v1`), per-file sha256 /
 *      crc32 / size check, unverified-entry check, totalSha256 check, 0-byte media guard.
 *   3. Conflict detection & ID remapping (projectId, nodeIds, edgeIds, taskIds, eventIds)
 *      without ever overwriting an existing same-ID or same-name project.
 *   4. Transactional journaled commit with full rollback on any failure.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { once } from 'node:events';
import { assertSafeSegment, resolveSafeMediaRealpath } from './securityR2.mjs';

export const ARCHIVE_FORMAT = 'reelnode.project.archive/v1';
export const ARCHIVE_VERSION = 1;

export const ZIP32_MAX_BYTES = 0xffffffff; // 4 GiB - 1 byte
export const DEFAULT_MAX_ENTRIES = 5000;
export const DEFAULT_MAX_ENTRY_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
export const DEFAULT_MAX_TOTAL_BYTES = ZIP32_MAX_BYTES;
export const DEFAULT_MAX_JSON_BYTES = 64 * 1024 * 1024; // 64 MiB

const LFH_SIG = 0x04034b50;
const DD_SIG = 0x08074b50;
const CDH_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const GPBF_ENCRYPTED = 0x0001;
const GPBF_DATA_DESC = 0x0008;
const GPBF_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_IFLNK = 0o120000;
const UNIX_IFREG = 0o100000;
const UNIX_IFDIR = 0o040000;
const EXTERNAL_ATTR_REGULAR_FILE = ((UNIX_IFREG | 0o644) << 16) >>> 0;

// Sidecar JSON stores keyed by `<dataDir>/<dir>/<projectId>.json`
const SIDECAR_SPECS = Object.freeze([
  { key: 'timeline-editor', dir: 'timeline', archivePath: 'sidecars/timeline-editor.json' },
  { key: 'episode-spec-fallback', dir: 'episode-spec', archivePath: 'sidecars/episode-spec-fallback.json' },
  { key: 'chapter-pipeline', dir: 'chapter-pipeline', archivePath: 'sidecars/chapter-pipeline.json' },
  { key: 'character-wardrobe', dir: 'character-wardrobe', archivePath: 'sidecars/character-wardrobe.json' },
  { key: 'director-stage', dir: 'director-stage', archivePath: 'sidecars/director-stage.json' },
  { key: 'lighting-presets', dir: 'lighting-presets', archivePath: 'sidecars/lighting-presets.json' },
  { key: 'multicam-grid', dir: 'multicam-grid', archivePath: 'sidecars/multicam-grid.json' },
  { key: 'style-packs', dir: 'style-packs', archivePath: 'sidecars/style-packs.json' },
  { key: 'turnaround-backfill', dir: 'turnaround-backfill', archivePath: 'sidecars/turnaround-backfill.json' },
  { key: 'voice-pipeline', dir: 'voice-pipeline', archivePath: 'sidecars/voice-pipeline.json' },
]);

const SIDECAR_BY_ARCHIVE_PATH = new Map(SIDECAR_SPECS.map((s) => [s.archivePath, s]));

const MEDIA_EXT_HINT = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif',
  '.mp4', '.mov', '.webm', '.mkv', '.avi',
  '.wav', '.mp3', '.m4a', '.aac', '.ogg', '.flac',
]);

// IEEE 802.3 CRC32 fallback table for Node runtimes without `zlib.crc32`
let _crc32Table = null;
function getCrc32Table() {
  if (_crc32Table) return _crc32Table;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  _crc32Table = table;
  return table;
}

export function computeCrc32(buf, prev = 0) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf, prev >>> 0) >>> 0;
  }
  const table = getCrc32Table();
  let c = ((prev >>> 0) ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function hexCrc32(val) {
  return (val >>> 0).toString(16).padStart(8, '0');
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function timingSafeHexEqual(a, b) {
  const sa = String(a || '').toLowerCase();
  const sb = String(b || '').toLowerCase();
  if (!/^[0-9a-f]+$/.test(sa) || sa.length !== sb.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sa, 'hex'), Buffer.from(sb, 'hex'));
}

function stripProtoReviver(k, v) {
  if (k === '__proto__' || k === 'constructor' || k === 'prototype') return undefined;
  return v;
}

function parseJsonSafe(rawText) {
  return JSON.parse(rawText, stripProtoReviver);
}

function atomicWriteBuffer(filePath, buf) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, filePath);
}

function atomicWriteJson(filePath, data) {
  atomicWriteBuffer(filePath, Buffer.from(`${JSON.stringify(data, null, 2)}\n`, 'utf-8'));
}

function makeArchiveError(code, message, status = 400, extra = {}) {
  const err = new Error(message || code);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function validateProjectId(projectId) {
  const raw = String(projectId || '').trim();
  const chk = assertSafeSegment(raw);
  if (!chk.ok) return { ok: false, error: chk.error };
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(chk.value)) {
    return { ok: false, error: '项目 ID 仅允许字母、数字、下划线和连字符（1-80 字符）' };
  }
  return { ok: true, value: chk.value };
}

/**
 * Validate a relative archive entry path strictly against zip-slip attacks.
 * Rejects absolute paths, drive letters, backslashes, null bytes, `.`, `..`,
 * double-encoded traversal, Windows reserved names, and prototype keys.
 */
export function validateArchiveEntryPath(rawPath, { allowTrailingSlash = false } = {}) {
  if (typeof rawPath !== 'string' || !rawPath) {
    return { ok: false, error: 'ZIP_PATH_EMPTY' };
  }
  if (rawPath.includes('\0') || rawPath.includes('\r') || rawPath.includes('\n')) {
    return { ok: false, error: 'ZIP_PATH_CONTROL_CHAR' };
  }
  if (rawPath.includes('\\')) {
    return { ok: false, error: 'ZIP_SLIP_BACKSLASH' };
  }
  if (rawPath.startsWith('/')) {
    return { ok: false, error: 'ZIP_SLIP_ABSOLUTE_PATH' };
  }
  if (/^[a-zA-Z]:/.test(rawPath)) {
    return { ok: false, error: 'ZIP_SLIP_DRIVE_LETTER' };
  }

  let normalized = rawPath;
  const isDir = normalized.endsWith('/');
  if (isDir) {
    if (!allowTrailingSlash) return { ok: false, error: 'ZIP_DIR_ENTRY_UNEXPECTED' };
    normalized = normalized.slice(0, -1);
    if (!normalized) return { ok: false, error: 'ZIP_PATH_EMPTY' };
  }

  const parts = normalized.split('/');
  const safeParts = [];
  for (const part of parts) {
    if (!part) return { ok: false, error: 'ZIP_PATH_EMPTY_SEGMENT' };
    const chk = assertSafeSegment(part);
    if (!chk.ok) {
      return { ok: false, error: `ZIP_SLIP_UNSAFE_SEGMENT:${part}` };
    }
    safeParts.push(part);
  }

  return { ok: true, path: isDir ? `${safeParts.join('/')}/` : safeParts.join('/'), isDir, parts: safeParts };
}

function isArchivePathAllowed(entryPath) {
  if (entryPath === 'manifest.json') return true;
  if (entryPath.startsWith('project/')) return true;
  if (entryPath.startsWith('media/')) return true;
  if (entryPath.startsWith('bridge/')) return true;
  if (entryPath.startsWith('sidecars/')) return SIDECAR_BY_ARCHIVE_PATH.has(entryPath);
  if (entryPath === 'runtime/agent-tasks.json' || entryPath === 'runtime/agent-events.json') return true;
  if (entryPath.startsWith('meta/')) return true;
  return false;
}

/**
 * Deterministic total checksum over all manifest file descriptors.
 */
export function computeManifestTotalSha256(files = []) {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const h = crypto.createHash('sha256');
  for (const f of sorted) {
    h.update(`${f.path}\0${f.size}\0${f.sha256}\n`, 'utf-8');
  }
  return h.digest('hex');
}

function checkNoSymlinkPath(absPath) {
  const st = fs.lstatSync(absPath);
  if (st.isSymbolicLink()) {
    throw makeArchiveError('SYMLINK_FORBIDDEN', `检测到符号链接，已拒绝：${absPath}`, 400);
  }
  return st;
}

async function writeChunk(stream, buf) {
  if (!buf || buf.length === 0) return;
  if (!stream.write(buf)) {
    await once(stream, 'drain');
  }
}

/**
 * Minimal streaming ZIP32 writer (supports STORE & DEFLATE, single-pass streaming via data descriptor).
 */
class StreamingZipWriter {
  constructor(writable) {
    this.writable = writable;
    this.offset = 0;
    this.entries = [];
  }

  _assertZip32Offset(val, label) {
    if (val > ZIP32_MAX_BYTES) {
      throw makeArchiveError(
        'ARCHIVE_SIZE_LIMIT_EXCEEDED',
        `${label} exceeds ZIP32 4 GiB limit (${val} bytes)`,
        413
      );
    }
  }

  async _writeRaw(buf) {
    this._assertZip32Offset(this.offset + buf.length, 'Archive size');
    await writeChunk(this.writable, buf);
    this.offset += buf.length;
  }

  _buildLocalHeader(nameBuf, method, gpbf, crc, compSize, uncompSize) {
    const hdr = Buffer.alloc(30);
    hdr.writeUInt32LE(LFH_SIG, 0);
    hdr.writeUInt16LE(20, 4); // version needed 2.0
    hdr.writeUInt16LE(gpbf, 6);
    hdr.writeUInt16LE(method, 8);
    hdr.writeUInt16LE(0, 10); // mod time
    hdr.writeUInt16LE(0x0021, 12); // mod date (1980-01-01)
    hdr.writeUInt32LE(crc >>> 0, 14);
    hdr.writeUInt32LE(compSize >>> 0, 18);
    hdr.writeUInt32LE(uncompSize >>> 0, 22);
    hdr.writeUInt16LE(nameBuf.length, 26);
    hdr.writeUInt16LE(0, 28); // extra len
    return hdr;
  }

  _buildDataDescriptor(crc, compSize, uncompSize) {
    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(DD_SIG, 0);
    dd.writeUInt32LE(crc >>> 0, 4);
    dd.writeUInt32LE(compSize >>> 0, 8);
    dd.writeUInt32LE(uncompSize >>> 0, 12);
    return dd;
  }

  async addBuffer(entryPath, rawBuffer, { compress = true } = {}) {
    const v = validateArchiveEntryPath(entryPath);
    if (!v.ok) throw makeArchiveError(v.error, `非法归档路径：${entryPath}`, 400);
    const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);
    const nameBuf = Buffer.from(v.path, 'utf-8');
    const localOffset = this.offset;
    this._assertZip32Offset(localOffset, 'Local header offset');

    const crc = computeCrc32(buf, 0);
    const sha256 = sha256Buffer(buf);
    let method = METHOD_STORE;
    let payload = buf;
    if (compress && buf.length > 0) {
      const deflated = zlib.deflateRawSync(buf, { level: 6 });
      if (deflated.length < buf.length) {
        method = METHOD_DEFLATE;
        payload = deflated;
      }
    }

    this._assertZip32Offset(buf.length, 'Entry uncompressed size');
    this._assertZip32Offset(payload.length, 'Entry compressed size');

    const gpbf = GPBF_UTF8;
    await this._writeRaw(this._buildLocalHeader(nameBuf, method, gpbf, crc, payload.length, buf.length));
    await this._writeRaw(nameBuf);
    await this._writeRaw(payload);

    this.entries.push({
      path: v.path,
      nameBuf,
      method,
      gpbf,
      crc,
      compSize: payload.length,
      uncompSize: buf.length,
      localOffset,
    });

    return { path: v.path, size: buf.length, sha256, crc32: hexCrc32(crc), method };
  }

  /**
   * Single-pass streaming write from disk using GPBF bit 3 data descriptor.
   * Never loads the whole file into memory.
   */
  async addFileStream(entryPath, absFilePath, { compress = false } = {}) {
    const v = validateArchiveEntryPath(entryPath);
    if (!v.ok) throw makeArchiveError(v.error, `非法归档路径：${entryPath}`, 400);
    const nameBuf = Buffer.from(v.path, 'utf-8');
    const localOffset = this.offset;
    this._assertZip32Offset(localOffset, 'Local header offset');

    const method = compress ? METHOD_DEFLATE : METHOD_STORE;
    const gpbf = GPBF_UTF8 | GPBF_DATA_DESC;

    await this._writeRaw(this._buildLocalHeader(nameBuf, method, gpbf, 0, 0, 0));
    await this._writeRaw(nameBuf);

    const sha = crypto.createHash('sha256');
    let crc = 0;
    let uncompSize = 0;
    let compSize = 0;

    const readStream = fs.createReadStream(absFilePath, { highWaterMark: 64 * 1024 });

    if (method === METHOD_STORE) {
      for await (const chunk of readStream) {
        uncompSize += chunk.length;
        compSize += chunk.length;
        this._assertZip32Offset(uncompSize, 'Entry size');
        crc = computeCrc32(chunk, crc);
        sha.update(chunk);
        await this._writeRaw(chunk);
      }
    } else {
      const deflater = zlib.createDeflateRaw({ level: 6 });
      const writeErr = { err: null };
      const pumpOut = (async () => {
        try {
          for await (const outChunk of deflater) {
            compSize += outChunk.length;
            this._assertZip32Offset(compSize, 'Entry compressed size');
            await this._writeRaw(outChunk);
          }
        } catch (err) {
          writeErr.err = err;
        }
      })();
      try {
        for await (const chunk of readStream) {
          uncompSize += chunk.length;
          this._assertZip32Offset(uncompSize, 'Entry size');
          crc = computeCrc32(chunk, crc);
          sha.update(chunk);
          if (!deflater.write(chunk)) {
            await once(deflater, 'drain');
          }
          if (writeErr.err) throw writeErr.err;
        }
        deflater.end();
      } catch (err) {
        deflater.destroy();
        readStream.destroy();
        await pumpOut;
        throw err;
      }
      await pumpOut;
      if (writeErr.err) throw writeErr.err;
    }

    await this._writeRaw(this._buildDataDescriptor(crc, compSize, uncompSize));

    const sha256 = sha.digest('hex');
    this.entries.push({
      path: v.path,
      nameBuf,
      method,
      gpbf,
      crc,
      compSize,
      uncompSize,
      localOffset,
    });

    return { path: v.path, size: uncompSize, sha256, crc32: hexCrc32(crc), method };
  }

  async finalize() {
    if (this.entries.length > 0xffff) {
      throw makeArchiveError('ARCHIVE_TOO_MANY_ENTRIES', 'ZIP32 supports at most 65535 entries', 413);
    }
    const cdOffset = this.offset;
    this._assertZip32Offset(cdOffset, 'Central directory offset');

    let cdSize = 0;
    for (const e of this.entries) {
      const cdh = Buffer.alloc(46);
      cdh.writeUInt32LE(CDH_SIG, 0);
      cdh.writeUInt16LE((3 << 8) | 20, 4); // version made by: Unix + 2.0
      cdh.writeUInt16LE(20, 6); // version needed
      cdh.writeUInt16LE(e.gpbf, 8);
      cdh.writeUInt16LE(e.method, 10);
      cdh.writeUInt16LE(0, 12); // mod time
      cdh.writeUInt16LE(0x0021, 14); // mod date
      cdh.writeUInt32LE(e.crc >>> 0, 16);
      cdh.writeUInt32LE(e.compSize >>> 0, 20);
      cdh.writeUInt32LE(e.uncompSize >>> 0, 24);
      cdh.writeUInt16LE(e.nameBuf.length, 28);
      cdh.writeUInt16LE(0, 30); // extra len
      cdh.writeUInt16LE(0, 32); // comment len
      cdh.writeUInt16LE(0, 34); // disk start
      cdh.writeUInt16LE(0, 36); // internal attrs
      cdh.writeUInt32LE(EXTERNAL_ATTR_REGULAR_FILE, 38);
      cdh.writeUInt32LE(e.localOffset >>> 0, 42);
      await this._writeRaw(cdh);
      await this._writeRaw(e.nameBuf);
      cdSize += 46 + e.nameBuf.length;
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(EOCD_SIG, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(cdSize >>> 0, 12);
    eocd.writeUInt32LE(cdOffset >>> 0, 16);
    eocd.writeUInt16LE(0, 20);
    await this._writeRaw(eocd);

    return { totalBytes: this.offset, entryCount: this.entries.length };
  }
}

function readExactSync(fd, length, position) {
  const buf = Buffer.alloc(length);
  let totalRead = 0;
  while (totalRead < length) {
    const n = fs.readSync(fd, buf, totalRead, length - totalRead, position + totalRead);
    if (n === 0) {
      throw makeArchiveError('ZIP_TRUNCATED', `ZIP 文件被截断（offset=${position}, need=${length}）`, 400);
    }
    totalRead += n;
  }
  return buf;
}

/**
 * Parse ZIP32 End of Central Directory & Central Directory with strict security validation.
 */
function parseZipCentralDirectory(fd, fileSize, opts = {}) {
  const maxEntries = Number(opts.maxEntries) || DEFAULT_MAX_ENTRIES;
  const maxEntryBytes = Number(opts.maxEntryBytes) || DEFAULT_MAX_ENTRY_BYTES;
  const maxTotalBytes = Number(opts.maxTotalBytes) || DEFAULT_MAX_TOTAL_BYTES;

  if (fileSize < 22) {
    throw makeArchiveError('ZIP_INVALID', 'ZIP 文件过小或格式无效', 400);
  }

  const tailLen = Math.min(fileSize, 65535 + 22);
  const tailStart = fileSize - tailLen;
  const tail = readExactSync(fd, tailLen, tailStart);

  let eocdPos = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLen === tail.length) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    throw makeArchiveError('ZIP_EOCD_NOT_FOUND', '无法找到 ZIP 中央目录结束标记', 400);
  }

  const diskNo = tail.readUInt16LE(eocdPos + 4);
  const cdDiskNo = tail.readUInt16LE(eocdPos + 6);
  const entriesOnDisk = tail.readUInt16LE(eocdPos + 8);
  const totalEntries = tail.readUInt16LE(eocdPos + 10);
  const cdSize = tail.readUInt32LE(eocdPos + 12);
  const cdOffset = tail.readUInt32LE(eocdPos + 16);

  if (diskNo !== 0 || cdDiskNo !== 0 || entriesOnDisk !== totalEntries) {
    throw makeArchiveError('ZIP_MULTIDISK_UNSUPPORTED', '不支持多卷 ZIP 归档', 400);
  }
  if (totalEntries > maxEntries) {
    throw makeArchiveError('ZIP_TOO_MANY_ENTRIES', `归档条目数超限（${totalEntries} > ${maxEntries}）`, 400);
  }
  if (cdOffset + cdSize > tailStart + eocdPos) {
    throw makeArchiveError('ZIP_CD_OUT_OF_BOUNDS', 'ZIP 中央目录越界', 400);
  }

  const cdBuf = cdSize > 0 ? readExactSync(fd, cdSize, cdOffset) : Buffer.alloc(0);
  const entries = [];
  const seen = new Set();
  let ptr = 0;
  let declaredTotalBytes = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > cdBuf.length) {
      throw makeArchiveError('ZIP_CD_TRUNCATED', 'ZIP 中央目录记录被截断', 400);
    }
    if (cdBuf.readUInt32LE(ptr) !== CDH_SIG) {
      throw makeArchiveError('ZIP_CD_BAD_SIGNATURE', 'ZIP 中央目录签名无效', 400);
    }
    const versionMadeBy = cdBuf.readUInt16LE(ptr + 4);
    const gpbf = cdBuf.readUInt16LE(ptr + 8);
    const method = cdBuf.readUInt16LE(ptr + 10);
    const crc = cdBuf.readUInt32LE(ptr + 16);
    const compSize = cdBuf.readUInt32LE(ptr + 20);
    const uncompSize = cdBuf.readUInt32LE(ptr + 24);
    const nameLen = cdBuf.readUInt16LE(ptr + 28);
    const extraLen = cdBuf.readUInt16LE(ptr + 30);
    const commentLen = cdBuf.readUInt16LE(ptr + 32);
    const externalAttrs = cdBuf.readUInt32LE(ptr + 38);
    const localHeaderOffset = cdBuf.readUInt32LE(ptr + 42);

    const recordEnd = ptr + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdBuf.length) {
      throw makeArchiveError('ZIP_CD_RECORD_TRUNCATED', 'ZIP 中央目录条目越界', 400);
    }

    const rawName = cdBuf.slice(ptr + 46, ptr + 46 + nameLen).toString('utf-8');
    ptr = recordEnd;

    if ((gpbf & GPBF_ENCRYPTED) !== 0) {
      throw makeArchiveError('ZIP_ENCRYPTED_FORBIDDEN', `不支持加密 ZIP 条目：${rawName}`, 400);
    }

    // Detect Unix symlinks & special device files (FIFO, socket, block/char)
    const unixMode = (externalAttrs >>> 16) & 0xffff;
    const unixType = unixMode & UNIX_FILE_TYPE_MASK;
    if (unixType === UNIX_IFLNK) {
      throw makeArchiveError('ZIP_SYMLINK_FORBIDDEN', `拒绝包含符号链接的归档条目：${rawName}`, 400);
    }
    if (unixType !== 0 && unixType !== UNIX_IFREG && unixType !== UNIX_IFDIR) {
      throw makeArchiveError('ZIP_SPECIAL_FILE_FORBIDDEN', `拒绝包含特殊文件类型的归档条目：${rawName}`, 400);
    }
    // MS-DOS/Unix symlink safety: check creator OS == Unix (3) also already covered above
    void versionMadeBy;

    const pathCheck = validateArchiveEntryPath(rawName, { allowTrailingSlash: true });
    if (!pathCheck.ok) {
      throw makeArchiveError(pathCheck.error, `zip-slip 安全拦截：${rawName}`, 400);
    }
    if (pathCheck.isDir || unixType === UNIX_IFDIR) {
      continue;
    }

    if (seen.has(pathCheck.path)) {
      throw makeArchiveError('ZIP_DUPLICATE_ENTRY', `归档包含重复条目：${pathCheck.path}`, 400);
    }
    seen.add(pathCheck.path);

    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      throw makeArchiveError('ZIP_UNSUPPORTED_METHOD', `不支持的压缩方式(${method})：${pathCheck.path}`, 400);
    }
    if (!isArchivePathAllowed(pathCheck.path)) {
      throw makeArchiveError('ZIP_UNEXPECTED_ENTRY_PATH', `归档包含未授权目录路径：${pathCheck.path}`, 400);
    }
    if (uncompSize > maxEntryBytes) {
      throw makeArchiveError('ZIP_ENTRY_TOO_LARGE', `归档单文件超过大小上限：${pathCheck.path}`, 413);
    }
    declaredTotalBytes += uncompSize;
    if (declaredTotalBytes > maxTotalBytes) {
      throw makeArchiveError('ZIP_TOTAL_TOO_LARGE', '归档解压总大小超过上限', 413);
    }
    if (localHeaderOffset + 30 > cdOffset) {
      throw makeArchiveError('ZIP_LFH_OUT_OF_BOUNDS', `本地文件头越界：${pathCheck.path}`, 400);
    }

    entries.push({
      path: pathCheck.path,
      parts: pathCheck.parts,
      method,
      gpbf,
      crc,
      compSize,
      uncompSize,
      localHeaderOffset,
      cdOffset,
    });
  }

  return entries;
}

/**
 * Stream-extract one ZIP entry to `destPath`, verifying bounds, CRC32, size, and SHA-256 on the fly.
 */
async function extractZipEntryToFile(fd, entry, destPath, { maxEntryBytes, maxRemainingBytes }) {
  const lfh = readExactSync(fd, 30, entry.localHeaderOffset);
  if (lfh.readUInt32LE(0) !== LFH_SIG) {
    throw makeArchiveError('ZIP_LFH_BAD_SIGNATURE', `本地文件头签名无效：${entry.path}`, 400);
  }
  const nameLen = lfh.readUInt16LE(26);
  const extraLen = lfh.readUInt16LE(28);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compSize;
  if (dataEnd > entry.cdOffset) {
    throw makeArchiveError('ZIP_DATA_OUT_OF_BOUNDS', `条目数据越界：${entry.path}`, 400);
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const writeStream = fs.createWriteStream(destPath, { flags: 'wx' });
  const sha = crypto.createHash('sha256');
  let crc = 0;
  let actualUncompSize = 0;

  const limit = Math.min(maxEntryBytes, maxRemainingBytes);
  const compStream = entry.compSize > 0
    ? fs.createReadStream(null, { fd, start: dataStart, end: dataEnd - 1, autoClose: false, highWaterMark: 64 * 1024 })
    : null;

  try {
    if (!compStream) {
      if (entry.method === METHOD_DEFLATE) {
        throw makeArchiveError('ZIP_DEFLATE_INVALID', `DEFLATE 条目压缩体为空：${entry.path}`, 400);
      }
    } else if (entry.method === METHOD_STORE) {
      for await (const chunk of compStream) {
        actualUncompSize += chunk.length;
        if (actualUncompSize > limit) {
          throw makeArchiveError('ZIP_BOMB_LIMIT_EXCEEDED', `解压大小超过安全上限：${entry.path}`, 413);
        }
        crc = computeCrc32(chunk, crc);
        sha.update(chunk);
        if (!writeStream.write(chunk)) {
          await once(writeStream, 'drain');
        }
      }
    } else {
      const inflater = zlib.createInflateRaw({ chunkSize: 64 * 1024 });
      compStream.on('error', (err) => inflater.destroy(err));
      compStream.pipe(inflater);
      try {
        for await (const chunk of inflater) {
          actualUncompSize += chunk.length;
          if (actualUncompSize > limit) {
            throw makeArchiveError('ZIP_BOMB_LIMIT_EXCEEDED', `解压大小超过安全上限：${entry.path}`, 413);
          }
          crc = computeCrc32(chunk, crc);
          sha.update(chunk);
          if (!writeStream.write(chunk)) {
            await once(writeStream, 'drain');
          }
        }
      } catch (err) {
        compStream.unpipe(inflater);
        compStream.destroy();
        inflater.destroy();
        if (err.code && String(err.code).startsWith('ZIP_')) throw err;
        throw makeArchiveError('ZIP_DEFLATE_CORRUPT', `解压失败（${entry.path}）：${err.message}`, 400);
      }
    }
    writeStream.end();
    await once(writeStream, 'finish');
  } catch (err) {
    writeStream.destroy();
    throw err;
  }

  if (actualUncompSize !== entry.uncompSize) {
    throw makeArchiveError(
      'ZIP_SIZE_MISMATCH',
      `条目解压大小不匹配（${entry.path}: got=${actualUncompSize}, expected=${entry.uncompSize}）`,
      400
    );
  }
  if ((crc >>> 0) !== (entry.crc >>> 0)) {
    throw makeArchiveError(
      'ZIP_CRC_MISMATCH',
      `条目 CRC32 校验失败（${entry.path}: got=${hexCrc32(crc)}, expected=${hexCrc32(entry.crc)}）`,
      400
    );
  }

  return {
    path: entry.path,
    size: actualUncompSize,
    crc32: hexCrc32(crc),
    sha256: sha.digest('hex'),
  };
}

function readJsonIfExistsNoSymlink(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const st = checkNoSymlinkPath(filePath);
  if (!st.isFile()) return null;
  const text = fs.readFileSync(filePath, 'utf-8');
  return { raw: Buffer.from(text, 'utf-8'), parsed: parseJsonSafe(text) };
}

function walkRegularFilesStrict(rootDir, baseRelPrefix, { checkEmpty = false, checkMediaRealpath = null } = {}) {
  const results = [];
  if (!fs.existsSync(rootDir)) return results;
  checkNoSymlinkPath(rootDir);

  const stack = [{ abs: rootDir, relParts: [] }];
  while (stack.length > 0) {
    const cur = stack.pop();
    const names = fs.readdirSync(cur.abs).sort();
    for (const name of names) {
      if (name.endsWith('.tmp')) continue;
      const segChk = assertSafeSegment(name);
      if (!segChk.ok) {
        throw makeArchiveError('UNSAFE_FILE_SEGMENT', `非法文件名：${name}`, 400);
      }
      const abs = path.join(cur.abs, name);
      const st = checkNoSymlinkPath(abs);
      const relParts = [...cur.relParts, name];
      if (st.isDirectory()) {
        stack.push({ abs, relParts });
      } else if (st.isFile()) {
        const relPath = relParts.join('/');
        if (checkMediaRealpath) {
          const safe = resolveSafeMediaRealpath(checkMediaRealpath.dataDir, checkMediaRealpath.projectId, relPath);
          if (!safe.ok) {
            throw makeArchiveError('UNSAFE_MEDIA_PATH', safe.error, 400);
          }
        }
        if (checkEmpty && st.size === 0) {
          throw makeArchiveError('MEDIA_EMPTY', `检测到 0 字节媒体文件：${relPath}`, 400);
        }
        const ext = path.extname(name).toLowerCase();
        results.push({
          archivePath: `${baseRelPrefix}/${relPath}`,
          absPath: abs,
          relPath,
          size: st.size,
          isMedia: MEDIA_EXT_HINT.has(ext) || baseRelPrefix === 'media',
        });
      }
    }
  }
  results.sort((a, b) => (a.archivePath < b.archivePath ? -1 : a.archivePath > b.archivePath ? 1 : 0));
  return results;
}

function collectFrameBindings(projectDoc, episodeSpec, production, multicamGrid, timelineEditor) {
  const bindings = [];
  const pushBinding = (source, id, field, value) => {
    if (value === undefined || value === null || value === '') return;
    bindings.push({ source, id: String(id || ''), field, value });
  };

  for (const node of Array.isArray(projectDoc?.nodes) ? projectDoc.nodes : []) {
    const d = node?.data || {};
    for (const k of ['firstFrame', 'lastFrame', 'firstFramePath', 'lastFramePath', 'startFrame', 'endFrame', 'frameBindings', 'tailFrameRelay', 'lastFrameUrl', 'firstFrameUrl']) {
      if (d[k] !== undefined && d[k] !== null && d[k] !== '') pushBinding('node', node.id, k, d[k]);
    }
  }
  for (const shot of Array.isArray(episodeSpec?.shots) ? episodeSpec.shots : []) {
    for (const k of ['firstFrame', 'lastFrame', 'firstFramePath', 'lastFramePath', 'startFrame', 'endFrame', 'frameBindings']) {
      if (shot?.[k] !== undefined && shot?.[k] !== null && shot?.[k] !== '') pushBinding('episode_spec_shot', shot.id || shot.shotId, k, shot[k]);
    }
  }
  if (production?.shots && typeof production.shots === 'object') {
    for (const [shotId, shot] of Object.entries(production.shots)) {
      for (const k of ['firstFrame', 'lastFrame', 'lastFramePath', 'firstFramePath', 'frameBindings']) {
        if (shot?.[k] !== undefined && shot?.[k] !== null && shot?.[k] !== '') pushBinding('production_shot', shotId, k, shot[k]);
      }
    }
  }
  if (multicamGrid?.records && typeof multicamGrid.records === 'object') {
    for (const [shotId, rec] of Object.entries(multicamGrid.records)) {
      if (rec?.selectedFirstFrame) pushBinding('multicam_grid', shotId, 'selectedFirstFrame', rec.selectedFirstFrame);
      if (rec?.firstFrame) pushBinding('multicam_grid', shotId, 'firstFrame', rec.firstFrame);
    }
  }
  for (const clip of Array.isArray(timelineEditor?.clips) ? timelineEditor.clips : []) {
    for (const k of ['firstFrame', 'lastFrame', 'firstFramePath', 'lastFramePath']) {
      if (clip?.[k] !== undefined && clip?.[k] !== null && clip?.[k] !== '') pushBinding('timeline_clip', clip.id, k, clip[k]);
    }
  }
  return bindings;
}

function collectCards(projectDoc, episodeSpec, consistency, wardrobe) {
  const characters = [];
  const scenes = [];
  const props = [];

  if (Array.isArray(episodeSpec?.characters)) characters.push(...episodeSpec.characters);
  if (Array.isArray(episodeSpec?.scenes)) scenes.push(...episodeSpec.scenes);
  if (Array.isArray(episodeSpec?.props)) props.push(...episodeSpec.props);

  if (consistency?.characters && typeof consistency.characters === 'object') {
    for (const [id, c] of Object.entries(consistency.characters)) {
      if (!characters.some((x) => x && (x.id === id || x.characterId === id))) {
        characters.push({ id, ...c });
      }
    }
  }
  if (consistency?.scenes && typeof consistency.scenes === 'object') {
    for (const [id, s] of Object.entries(consistency.scenes)) {
      if (!scenes.some((x) => x && (x.id === id || x.sceneId === id))) {
        scenes.push({ id, ...s });
      }
    }
  }
  if (consistency?.props && typeof consistency.props === 'object') {
    for (const [id, p] of Object.entries(consistency.props)) {
      if (!props.some((x) => x && (x.id === id || x.propId === id))) {
        props.push({ id, ...p });
      }
    }
  }
  if (wardrobe?.characters && typeof wardrobe.characters === 'object') {
    for (const [id, w] of Object.entries(wardrobe.characters)) {
      if (!characters.some((x) => x && (x.id === id || x.characterId === id))) {
        characters.push({ id, ...w });
      }
    }
  }

  for (const node of Array.isArray(projectDoc?.nodes) ? projectDoc.nodes : []) {
    const t = String(node?.type || '').toLowerCase();
    if (t === 'character' || t === 'charactercard' || t === 'character_card') {
      characters.push({ nodeId: node.id, ...(node.data || {}) });
    } else if (t === 'scene' || t === 'scenecard' || t === 'scene_card' || t === 'location') {
      scenes.push({ nodeId: node.id, ...(node.data || {}) });
    } else if (t === 'prop' || t === 'propcard' || t === 'prop_card') {
      props.push({ nodeId: node.id, ...(node.data || {}) });
    }
  }

  return { characters, scenes, props };
}

function collectReviewDecisions(projectDoc, agentTasks, agentEvents) {
  const decisions = [];
  if (Array.isArray(projectDoc?.reviewDecisions)) {
    decisions.push(...projectDoc.reviewDecisions);
  }
  for (const ev of agentEvents) {
    if (ev && /review/i.test(String(ev.type || ''))) {
      decisions.push({ source: 'agent_event', ...ev });
    }
  }
  for (const t of agentTasks) {
    if (t && (t.review || t.reviewDecision || t.status === 'approved' || t.status === 'rejected')) {
      decisions.push({
        source: 'agent_task',
        taskId: t.taskId || t.id,
        nodeId: t.nodeId,
        status: t.status,
        decision: t.reviewDecision || t.review?.decision || null,
        feedback: t.reviewFeedback || t.review?.feedback || '',
      });
    }
  }
  return decisions;
}

function collectRevisionHistory(projectDoc, wardrobe, multicamGrid, turnaround) {
  return {
    projectRevision: Number(projectDoc?.revision || 0),
    documentRevision: projectDoc?.documentRevision ?? null,
    snapshots: Array.isArray(projectDoc?.snapshots) ? projectDoc.snapshots : [],
    trash: Array.isArray(projectDoc?.trash) ? projectDoc.trash : [],
    history: Array.isArray(projectDoc?.history) ? projectDoc.history : [],
    wardrobeVersions: wardrobe?.characters && typeof wardrobe.characters === 'object' ? wardrobe.characters : {},
    multicamVersions: multicamGrid?.records && typeof multicamGrid.records === 'object' ? multicamGrid.records : {},
    turnaroundVersions: turnaround?.records && typeof turnaround.records === 'object' ? turnaround.records : {},
  };
}

/**
 * Preflight & plan all files to include in a project archive without reading large media into RAM.
 */
export function planProjectArchiveExport(dataDir, projectId, opts = {}) {
  const idChk = validateProjectId(projectId);
  if (!idChk.ok) {
    return { ok: false, status: 400, error: idChk.error };
  }
  const safeId = idChk.value;
  const projectDir = path.resolve(dataDir, 'projects', safeId);

  try {
    const bufferEntries = [];
    const fileEntries = [];
    const parsedByPath = new Map();

    let foundAnything = false;

    if (fs.existsSync(projectDir)) {
      checkNoSymlinkPath(projectDir);
      const topItems = fs.readdirSync(projectDir).sort();
      for (const name of topItems) {
        if (name.endsWith('.tmp')) continue;
        const abs = path.join(projectDir, name);
        const st = checkNoSymlinkPath(abs);
        if (st.isFile() && name.toLowerCase().endsWith('.json')) {
          const segChk = assertSafeSegment(name);
          if (!segChk.ok) throw makeArchiveError('UNSAFE_FILE_SEGMENT', segChk.error, 400);
          const raw = fs.readFileSync(abs);
          const parsed = parseJsonSafe(raw.toString('utf-8'));
          const archivePath = `project/${name}`;
          bufferEntries.push({ archivePath, category: 'project', buffer: raw, compress: true });
          parsedByPath.set(archivePath, parsed);
          foundAnything = true;
        }
      }

      const mediaDir = path.join(projectDir, 'media');
      if (fs.existsSync(mediaDir)) {
        const mediaFiles = walkRegularFilesStrict(mediaDir, 'media', {
          checkEmpty: opts.allowEmptyMedia !== true,
          checkMediaRealpath: { dataDir, projectId: safeId },
        });
        for (const mf of mediaFiles) {
          fileEntries.push({
            archivePath: mf.archivePath,
            category: 'media',
            absPath: mf.absPath,
            size: mf.size,
            compress: false, // stream raw bytes for media
          });
          foundAnything = true;
        }
      }

      const bridgeDir = path.join(projectDir, 'bridge');
      if (fs.existsSync(bridgeDir)) {
        const bridgeFiles = walkRegularFilesStrict(bridgeDir, 'bridge', { checkEmpty: false });
        for (const bf of bridgeFiles) {
          fileEntries.push({
            archivePath: bf.archivePath,
            category: 'bridge',
            absPath: bf.absPath,
            size: bf.size,
            compress: !bf.isMedia,
          });
          foundAnything = true;
        }
      }
    }

    // Per-project sidecars
    for (const sc of SIDECAR_SPECS) {
      const scPath = path.resolve(dataDir, sc.dir, `${safeId}.json`);
      const loaded = readJsonIfExistsNoSymlink(scPath);
      if (loaded) {
        bufferEntries.push({ archivePath: sc.archivePath, category: 'sidecar', buffer: loaded.raw, compress: true });
        parsedByPath.set(sc.archivePath, loaded.parsed);
        foundAnything = true;
      }
    }

    if (!foundAnything) {
      return { ok: false, status: 404, error: `PROJECT_NOT_FOUND:${safeId}` };
    }

    // Filtered runtime tasks & events (review decisions!)
    const tasksFile = readJsonIfExistsNoSymlink(path.resolve(dataDir, 'agent-tasks.json'));
    const projectTasks = Array.isArray(tasksFile?.parsed?.tasks)
      ? tasksFile.parsed.tasks.filter((t) => t && t.projectId === safeId)
      : [];
    if (projectTasks.length > 0) {
      const tasksBuf = Buffer.from(`${JSON.stringify({ tasks: projectTasks }, null, 2)}\n`, 'utf-8');
      bufferEntries.push({ archivePath: 'runtime/agent-tasks.json', category: 'runtime', buffer: tasksBuf, compress: true });
    }

    const eventsFile = readJsonIfExistsNoSymlink(path.resolve(dataDir, 'agent-events.json'));
    const projectEvents = Array.isArray(eventsFile?.parsed)
      ? eventsFile.parsed.filter((e) => e && e.projectId === safeId)
      : [];
    if (projectEvents.length > 0) {
      const eventsBuf = Buffer.from(`${JSON.stringify(projectEvents, null, 2)}\n`, 'utf-8');
      bufferEntries.push({ archivePath: 'runtime/agent-events.json', category: 'runtime', buffer: eventsBuf, compress: true });
    }

    const projectDoc = parsedByPath.get('project/project.json') || { id: safeId, nodes: [], edges: [], timelineOrder: [] };
    const episodeSpec = parsedByPath.get('project/episode-spec.json') || parsedByPath.get('sidecars/episode-spec-fallback.json') || null;
    const consistency = parsedByPath.get('project/consistency.json') || null;
    const production = parsedByPath.get('project/production.json') || null;
    const wardrobe = parsedByPath.get('sidecars/character-wardrobe.json') || null;
    const multicamGrid = parsedByPath.get('sidecars/multicam-grid.json') || null;
    const turnaround = parsedByPath.get('sidecars/turnaround-backfill.json') || null;
    const timelineEditor = parsedByPath.get('sidecars/timeline-editor.json') || null;

    const cards = collectCards(projectDoc, episodeSpec, consistency, wardrobe);
    const reviewDecisions = collectReviewDecisions(projectDoc, projectTasks, projectEvents);
    const revisionHistory = collectRevisionHistory(projectDoc, wardrobe, multicamGrid, turnaround);
    const frameBindings = collectFrameBindings(projectDoc, episodeSpec, production, multicamGrid, timelineEditor);

    bufferEntries.push(
      { archivePath: 'meta/cards.json', category: 'meta', buffer: Buffer.from(`${JSON.stringify(cards, null, 2)}\n`, 'utf-8'), compress: true },
      { archivePath: 'meta/review-decisions.json', category: 'meta', buffer: Buffer.from(`${JSON.stringify(reviewDecisions, null, 2)}\n`, 'utf-8'), compress: true },
      { archivePath: 'meta/revision-history.json', category: 'meta', buffer: Buffer.from(`${JSON.stringify(revisionHistory, null, 2)}\n`, 'utf-8'), compress: true },
      { archivePath: 'meta/frame-bindings.json', category: 'meta', buffer: Buffer.from(`${JSON.stringify(frameBindings, null, 2)}\n`, 'utf-8'), compress: true },
    );

    const totalUncompressed =
      bufferEntries.reduce((s, e) => s + e.buffer.length, 0) +
      fileEntries.reduce((s, e) => s + e.size, 0);
    if (totalUncompressed > ZIP32_MAX_BYTES) {
      return {
        ok: false,
        status: 413,
        error: 'ARCHIVE_SIZE_LIMIT_EXCEEDED',
        message: `Project exceeds ZIP32 4 GiB limit (${totalUncompressed} bytes)`,
      };
    }

    const summary = {
      fileCount: bufferEntries.length + fileEntries.length,
      mediaCount: fileEntries.filter((f) => f.category === 'media').length,
      totalBytes: totalUncompressed,
      nodeCount: Array.isArray(projectDoc.nodes) ? projectDoc.nodes.length : 0,
      edgeCount: Array.isArray(projectDoc.edges) ? projectDoc.edges.length : 0,
      characterCardCount: cards.characters.length,
      sceneCardCount: cards.scenes.length,
      propCardCount: cards.props.length,
      reviewDecisionCount: reviewDecisions.length,
      revisionCount: revisionHistory.snapshots.length,
      trashCount: revisionHistory.trash.length,
      frameBindingCount: frameBindings.length,
      taskCount: projectTasks.length,
      eventCount: projectEvents.length,
    };

    return {
      ok: true,
      projectId: safeId,
      title: String(projectDoc.title || projectDoc.name || safeId),
      revision: Number(projectDoc.revision || 0),
      bufferEntries,
      fileEntries,
      summary,
    };
  } catch (err) {
    return {
      ok: false,
      status: err.status || 400,
      error: err.code || 'ARCHIVE_EXPORT_PLAN_FAILED',
      message: err.message,
    };
  }
}

/**
 * Stream a complete `reelnode.project.archive/v1` ZIP to any Node writable stream.
 * Media files are streamed in 64 KiB chunks without loading them into memory.
 */
export async function exportProjectArchiveToStream(dataDir, projectId, writable, opts = {}) {
  const plan = opts._plan || planProjectArchiveExport(dataDir, projectId, opts);
  if (!plan.ok) return plan;

  const writer = new StreamingZipWriter(writable);
  const manifestFiles = [];

  for (const entry of plan.bufferEntries) {
    const meta = await writer.addBuffer(entry.archivePath, entry.buffer, { compress: entry.compress });
    manifestFiles.push({
      path: meta.path,
      category: entry.category,
      size: meta.size,
      sha256: meta.sha256,
      crc32: meta.crc32,
      method: meta.method === METHOD_DEFLATE ? 'deflate' : 'store',
    });
  }

  for (const entry of plan.fileEntries) {
    const meta = await writer.addFileStream(entry.archivePath, entry.absPath, { compress: entry.compress });
    manifestFiles.push({
      path: meta.path,
      category: entry.category,
      size: meta.size,
      sha256: meta.sha256,
      crc32: meta.crc32,
      method: meta.method === METHOD_DEFLATE ? 'deflate' : 'store',
    });
  }

  manifestFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const totalSha256 = computeManifestTotalSha256(manifestFiles);
  const manifest = {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    archiveId: `arch_${crypto.randomBytes(8).toString('hex')}`,
    createdAt: new Date().toISOString(),
    sourceProject: {
      id: plan.projectId,
      title: plan.title,
      revision: plan.revision,
    },
    summary: {
      ...plan.summary,
      fileCount: manifestFiles.length,
      totalBytes: manifestFiles.reduce((s, f) => s + f.size, 0),
    },
    files: manifestFiles,
    totalSha256,
  };

  await writer.addBuffer('manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf-8'), { compress: true });
  const finalized = await writer.finalize();

  return {
    ok: true,
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    manifest,
    archiveBytes: finalized.totalBytes,
    entryCount: finalized.entryCount,
  };
}

/**
 * Atomically export a project archive ZIP to `outputZipPath`.
 */
export async function exportProjectArchiveToFile(dataDir, projectId, outputZipPath, opts = {}) {
  const plan = planProjectArchiveExport(dataDir, projectId, opts);
  if (!plan.ok) return plan;

  const absOut = path.resolve(outputZipPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const tmpOut = `${absOut}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const ws = fs.createWriteStream(tmpOut, { flags: 'wx' });

  try {
    const res = await exportProjectArchiveToStream(dataDir, projectId, ws, { ...opts, _plan: plan });
    ws.end();
    await once(ws, 'finish');
    if (!res.ok) {
      fs.rmSync(tmpOut, { force: true });
      return res;
    }
    fs.renameSync(tmpOut, absOut);
    return { ...res, outputPath: absOut };
  } catch (err) {
    ws.destroy();
    fs.rmSync(tmpOut, { force: true });
    return { ok: false, status: err.status || 500, error: err.code || 'ARCHIVE_EXPORT_FAILED', message: err.message };
  }
}

function listExistingProjects(dataDir) {
  const projectsDir = path.resolve(dataDir, 'projects');
  const ids = new Set();
  const titles = new Map(); // normalized title -> projectId

  if (fs.existsSync(projectsDir)) {
    for (const name of fs.readdirSync(projectsDir)) {
      const pDir = path.join(projectsDir, name);
      try {
        const st = fs.lstatSync(pDir);
        if (!st.isDirectory()) continue;
      } catch {
        continue;
      }
      ids.add(name);
      const docPath = path.join(pDir, 'project.json');
      if (fs.existsSync(docPath)) {
        try {
          const doc = parseJsonSafe(fs.readFileSync(docPath, 'utf-8'));
          const title = String(doc?.title || doc?.name || '').trim().toLowerCase();
          if (title) titles.set(title, name);
        } catch { /* ignore */ }
      }
    }
  }

  for (const sc of SIDECAR_SPECS) {
    const scDir = path.resolve(dataDir, sc.dir);
    if (!fs.existsSync(scDir)) continue;
    try {
      if (!fs.lstatSync(scDir).isDirectory()) continue;
      for (const name of fs.readdirSync(scDir)) {
        if (name.endsWith('.json') && name !== 'export-jobs.json') {
          const full = path.join(scDir, name);
          if (fs.lstatSync(full).isFile()) {
            ids.add(name.slice(0, -5));
          }
        }
      }
    } catch { /* ignore unreadable/non-dir sidecar path during discovery */ }
  }

  return { ids, titles };
}

function generateUniqueProjectId(baseId, existingIds) {
  const cleanBase = String(baseId || 'project').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) || 'project';
  for (let i = 0; i < 50; i += 1) {
    const suffix = i === 0 ? `_imp_${crypto.randomBytes(3).toString('hex')}` : `_imp_${crypto.randomBytes(4).toString('hex')}`;
    const candidate = `${cleanBase.slice(0, 80 - suffix.length)}${suffix}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `proj_${crypto.randomBytes(6).toString('hex')}`;
}

function rewriteStringsDeep(value, replaceFn) {
  if (typeof value === 'string') return replaceFn(value);
  if (Array.isArray(value)) return value.map((item) => rewriteStringsDeep(item, replaceFn));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = rewriteStringsDeep(v, replaceFn);
    }
    return out;
  }
  return value;
}

function remapObjectKeysByMap(obj, keyMap) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[keyMap[k] || k] = v;
  }
  return out;
}

function buildIdMap({ sourceProjectId, targetProjectId, projectDoc, projectTasks, projectEvents, existingTaskIds, existingEventIds, forceRemapIds }) {
  const needGraphRemap = forceRemapIds || sourceProjectId !== targetProjectId;
  const shortTag = crypto.randomBytes(3).toString('hex');

  const nodes = {};
  const edges = {};
  const tasks = {};
  const events = {};

  if (needGraphRemap) {
    for (const n of Array.isArray(projectDoc?.nodes) ? projectDoc.nodes : []) {
      if (n?.id && !nodes[n.id]) {
        nodes[n.id] = `${String(n.id).slice(0, 64)}_${shortTag}`;
      }
    }
    for (const e of Array.isArray(projectDoc?.edges) ? projectDoc.edges : []) {
      if (e?.id && !edges[e.id]) {
        edges[e.id] = `${String(e.id).slice(0, 64)}_${shortTag}`;
      }
    }
  }

  for (const t of projectTasks) {
    const tid = t?.taskId || t?.id;
    if (!tid) continue;
    if (needGraphRemap || existingTaskIds.has(tid)) {
      let nextId = `${String(tid).slice(0, 64)}_${shortTag}`;
      while (existingTaskIds.has(nextId)) {
        nextId = `task_${crypto.randomBytes(5).toString('hex')}`;
      }
      tasks[tid] = nextId;
    }
  }

  for (const ev of projectEvents) {
    if (!ev?.id) continue;
    if (needGraphRemap || existingEventIds.has(ev.id)) {
      let nextId = `${String(ev.id).slice(0, 64)}_${shortTag}`;
      while (existingEventIds.has(nextId)) {
        nextId = `ev_${crypto.randomBytes(5).toString('hex')}`;
      }
      events[ev.id] = nextId;
    }
  }

  return {
    projectId: { from: sourceProjectId, to: targetProjectId },
    nodes,
    edges,
    tasks,
    events,
    remapped: needGraphRemap || Object.keys(tasks).length > 0 || Object.keys(events).length > 0,
  };
}

function applyIdMapToProjectDoc(doc, idMap) {
  const replaceProjectPath = (s) => {
    if (idMap.projectId.from === idMap.projectId.to) return s;
    return s
      .replaceAll(`/api/media/${idMap.projectId.from}/`, `/api/media/${idMap.projectId.to}/`)
      .replaceAll(`projects/${idMap.projectId.from}/`, `projects/${idMap.projectId.to}/`);
  };

  const out = rewriteStringsDeep(doc, replaceProjectPath);
  out.id = idMap.projectId.to;
  if (out.projectId !== undefined) out.projectId = idMap.projectId.to;

  if (Array.isArray(out.nodes)) {
    out.nodes = out.nodes.map((n) => {
      if (!n || typeof n !== 'object') return n;
      const next = { ...n };
      if (idMap.nodes[next.id]) next.id = idMap.nodes[next.id];
      if (next.data && typeof next.data === 'object') {
        const d = { ...next.data };
        if (d.parentId && idMap.nodes[d.parentId]) d.parentId = idMap.nodes[d.parentId];
        if (d.sourceNodeId && idMap.nodes[d.sourceNodeId]) d.sourceNodeId = idMap.nodes[d.sourceNodeId];
        if (Array.isArray(d.refNodeIds)) d.refNodeIds = d.refNodeIds.map((rid) => idMap.nodes[rid] || rid);
        next.data = d;
      }
      return next;
    });
  }

  if (Array.isArray(out.edges)) {
    out.edges = out.edges.map((e) => {
      if (!e || typeof e !== 'object') return e;
      return {
        ...e,
        id: idMap.edges[e.id] || e.id,
        source: idMap.nodes[e.source] || e.source,
        target: idMap.nodes[e.target] || e.target,
      };
    });
  }

  if (Array.isArray(out.timelineOrder)) {
    out.timelineOrder = out.timelineOrder.map((nid) => idMap.nodes[nid] || nid);
  }

  if (Array.isArray(out.reviewDecisions)) {
    out.reviewDecisions = out.reviewDecisions.map((r) => {
      if (!r || typeof r !== 'object') return r;
      return {
        ...r,
        nodeId: r.nodeId ? (idMap.nodes[r.nodeId] || r.nodeId) : r.nodeId,
        taskId: r.taskId ? (idMap.tasks[r.taskId] || r.taskId) : r.taskId,
        projectId: r.projectId ? idMap.projectId.to : r.projectId,
      };
    });
  }

  if (Array.isArray(out.snapshots)) {
    out.snapshots = out.snapshots.map((snap) => {
      if (!snap || typeof snap !== 'object') return snap;
      const nextSnap = { ...snap };
      if (Array.isArray(nextSnap.nodes)) {
        nextSnap.nodes = nextSnap.nodes.map((n) => (n && n.id && idMap.nodes[n.id] ? { ...n, id: idMap.nodes[n.id] } : n));
      }
      return nextSnap;
    });
  }

  return out;
}

const NODE_REF_FIELD_NAMES = new Set([
  'nodeId',
  'targetId',
  'sourceNodeId',
  'nextNodeId',
  'fromNodeId',
  'toNodeId',
  'parentId',
  'clipNodeId',
  'characterNodeId',
]);

const NODE_REF_ARRAY_FIELDS = new Set([
  'refNodeIds',
  'nodeIds',
  'targetIds',
  'usedBy',
]);

const NODE_KEYED_MAP_FIELDS = new Set([
  'records',
  'relays',
  'candidates',
  'receipts',
  'inFlight',
  'keeps',
  'references',
  'dependencies',
  'bindings',
]);

function remapNodeAndTaskRefsDeep(value, idMap) {
  if (Array.isArray(value)) {
    return value.map((item) => remapNodeAndTaskRefsDeep(item, idMap));
  }
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (NODE_REF_FIELD_NAMES.has(k) && typeof v === 'string') {
      out[k] = idMap.nodes[v] || v;
    } else if (k === 'taskId' && typeof v === 'string') {
      out[k] = idMap.tasks[v] || v;
    } else if (NODE_REF_ARRAY_FIELDS.has(k) && Array.isArray(v)) {
      out[k] = v.map((item) => (typeof item === 'string' ? (idMap.nodes[item] || item) : remapNodeAndTaskRefsDeep(item, idMap)));
    } else if (NODE_KEYED_MAP_FIELDS.has(k) && v && typeof v === 'object' && !Array.isArray(v)) {
      const remappedMap = {};
      for (const [mk, mv] of Object.entries(v)) {
        if (mk === '__proto__' || mk === 'constructor' || mk === 'prototype') continue;
        const nextKey = idMap.nodes[mk] || mk;
        remappedMap[nextKey] = remapNodeAndTaskRefsDeep(mv, idMap);
      }
      out[k] = remappedMap;
    } else {
      out[k] = remapNodeAndTaskRefsDeep(v, idMap);
    }
  }
  return out;
}

const DEEP_REMAP_ARCHIVE_PATHS = new Set([
  'project/tail-frame-relays.json',
  'project/receipts.json',
  'sidecars/timeline-editor.json',
  'sidecars/multicam-grid.json',
  'sidecars/turnaround-backfill.json',
  'sidecars/voice-pipeline.json',
]);

function applyIdMapToJson(archivePath, data, idMap) {
  const replaceProjectPath = (s) => {
    if (idMap.projectId.from === idMap.projectId.to) return s;
    return s
      .replaceAll(`/api/media/${idMap.projectId.from}/`, `/api/media/${idMap.projectId.to}/`)
      .replaceAll(`projects/${idMap.projectId.from}/`, `projects/${idMap.projectId.to}/`);
  };

  if (archivePath === 'project/project.json') {
    return applyIdMapToProjectDoc(data, idMap);
  }

  let out = rewriteStringsDeep(data, replaceProjectPath);
  if (out && typeof out === 'object' && !Array.isArray(out)) {
    if ('projectId' in out) out.projectId = idMap.projectId.to;
    if (archivePath === 'project/assets.json' && out.assets && typeof out.assets === 'object') {
      for (const asset of Object.values(out.assets)) {
        if (asset && Array.isArray(asset.usedBy)) {
          asset.usedBy = asset.usedBy.map((nid) => idMap.nodes[nid] || nid);
        }
      }
    }
    if (archivePath === 'project/reference-nodes.json' && out.references && typeof out.references === 'object') {
      out.references = remapObjectKeysByMap(out.references, idMap.nodes);
    }
    if (archivePath === 'project/production.json' && out.dependencies && typeof out.dependencies === 'object') {
      out.dependencies = remapObjectKeysByMap(out.dependencies, idMap.nodes);
    }
  }
  if (DEEP_REMAP_ARCHIVE_PATHS.has(archivePath)) {
    out = remapNodeAndTaskRefsDeep(out, idMap);
    // For top-level map files where keys themselves may be nodeIds/targetIds
    if (out && typeof out === 'object' && !Array.isArray(out)) {
      out = remapObjectKeysByMap(out, idMap.nodes);
    }
  }
  return out;
}

function validateExtractedManifest(extractDir, extractedList, opts = {}) {
  const maxJsonBytes = Number(opts.maxJsonBytes) || DEFAULT_MAX_JSON_BYTES;
  const manifestInfo = extractedList.find((e) => e.path === 'manifest.json');
  if (!manifestInfo) {
    throw makeArchiveError('ARCHIVE_MANIFEST_MISSING', '归档缺少 manifest.json', 400);
  }
  if (manifestInfo.size > maxJsonBytes) {
    throw makeArchiveError('ARCHIVE_MANIFEST_TOO_LARGE', 'manifest.json 超过大小上限', 413);
  }

  const manifestAbs = path.join(extractDir, 'manifest.json');
  let manifest;
  try {
    manifest = parseJsonSafe(fs.readFileSync(manifestAbs, 'utf-8'));
  } catch {
    throw makeArchiveError('ARCHIVE_MANIFEST_INVALID_JSON', 'manifest.json 解析失败', 400);
  }

  if (!manifest || typeof manifest !== 'object') {
    throw makeArchiveError('ARCHIVE_MANIFEST_INVALID', 'manifest.json 格式无效', 400);
  }
  if (manifest.format !== ARCHIVE_FORMAT) {
    throw makeArchiveError(
      'ARCHIVE_FORMAT_MISMATCH',
      `不支持的归档格式：${String(manifest.format || 'missing')}（需要 ${ARCHIVE_FORMAT}）`,
      400
    );
  }
  if (Number(manifest.version) !== ARCHIVE_VERSION) {
    throw makeArchiveError(
      'ARCHIVE_VERSION_MISMATCH',
      `不支持的归档版本：${String(manifest.version)}（需要 ${ARCHIVE_VERSION}）`,
      400
    );
  }
  if (!Array.isArray(manifest.files)) {
    throw makeArchiveError('ARCHIVE_MANIFEST_NO_FILES', 'manifest.files 必须为数组', 400);
  }

  const extractedByPath = new Map();
  for (const item of extractedList) {
    if (item.path !== 'manifest.json') extractedByPath.set(item.path, item);
  }

  const seenManifestPaths = new Set();
  for (const mf of manifest.files) {
    if (!mf || typeof mf !== 'object') {
      throw makeArchiveError('ARCHIVE_MANIFEST_BAD_ENTRY', 'manifest.files 包含无效条目', 400);
    }
    const pChk = validateArchiveEntryPath(mf.path);
    if (!pChk.ok || pChk.path === 'manifest.json') {
      throw makeArchiveError('ZIP_SLIP_MANIFEST_PATH', `manifest 包含非法路径：${String(mf.path)}`, 400);
    }
    if (seenManifestPaths.has(pChk.path)) {
      throw makeArchiveError('ARCHIVE_MANIFEST_DUPLICATE', `manifest 包含重复路径：${pChk.path}`, 400);
    }
    seenManifestPaths.add(pChk.path);

    const actual = extractedByPath.get(pChk.path);
    if (!actual) {
      throw makeArchiveError('ARCHIVE_FILE_MISSING', `归档缺少 manifest 声明的文件：${pChk.path}`, 400);
    }
    if (Number(mf.size) !== actual.size) {
      throw makeArchiveError(
        'ARCHIVE_SIZE_MISMATCH',
        `文件大小不匹配（${pChk.path}: got=${actual.size}, expected=${mf.size}）`,
        400
      );
    }
    if (!timingSafeHexEqual(actual.sha256, mf.sha256)) {
      throw makeArchiveError(
        'ARCHIVE_SHA256_MISMATCH',
        `文件 SHA-256 校验失败（可能被篡改）：${pChk.path}`,
        400
      );
    }
    if (mf.crc32 && !timingSafeHexEqual(actual.crc32, mf.crc32)) {
      throw makeArchiveError('ARCHIVE_CRC_MISMATCH', `文件 CRC32 校验失败：${pChk.path}`, 400);
    }
    if (pChk.path.startsWith('media/') && actual.size === 0 && opts.allowEmptyMedia !== true) {
      throw makeArchiveError('MEDIA_EMPTY', `归档包含 0 字节媒体文件：${pChk.path}`, 400);
    }
  }

  for (const actualPath of extractedByPath.keys()) {
    if (!seenManifestPaths.has(actualPath)) {
      throw makeArchiveError('ARCHIVE_UNDECLARED_FILE', `归档包含未在 manifest 声明的文件：${actualPath}`, 400);
    }
  }

  const expectedTotalSha256 = computeManifestTotalSha256(manifest.files);
  if (!timingSafeHexEqual(expectedTotalSha256, manifest.totalSha256)) {
    throw makeArchiveError('ARCHIVE_TOTAL_SHA256_MISMATCH', '归档总校验 totalSha256 不匹配（可能被篡改）', 400);
  }

  return manifest;
}

function rollbackJournal(journal, backupDir) {
  // Restore pre-existing global files in reverse order
  for (let i = journal.backups.length - 1; i >= 0; i -= 1) {
    const b = journal.backups[i];
    try {
      if (b.existed) {
        atomicWriteBuffer(b.targetPath, fs.readFileSync(b.backupPath));
      } else if (fs.existsSync(b.targetPath)) {
        fs.rmSync(b.targetPath, { force: true });
      }
    } catch { /* best-effort rollback */ }
  }
  void backupDir;

  // Remove created files in reverse order
  for (let i = journal.createdFiles.length - 1; i >= 0; i -= 1) {
    try {
      if (fs.existsSync(journal.createdFiles[i])) {
        fs.rmSync(journal.createdFiles[i], { force: true });
      }
    } catch { /* best-effort rollback */ }
  }

  // Remove created directories in reverse order (only if empty or root project dir)
  for (let i = journal.createdDirs.length - 1; i >= 0; i -= 1) {
    const d = journal.createdDirs[i];
    try {
      if (d.forceTree) {
        fs.rmSync(d.path, { recursive: true, force: true });
      } else if (fs.existsSync(d.path)) {
        fs.rmdirSync(d.path);
      }
    } catch { /* leave non-empty shared parent dirs */ }
  }
}

function copyOrMoveFile(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    fs.renameSync(src, dst);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.copyFileSync(src, dst);
    fs.unlinkSync(src);
  }
}

/**
 * Transactionally import a `reelnode.project.archive/v1` ZIP into `dataDir`.
 *
 * Options:
 *   - conflictPolicy: `'remap'` (default) | `'error'`
 *   - targetProjectId: optional explicit destination project ID
 *   - remapIds: boolean — force remapping of node/edge/task/event IDs even without projectId conflict
 *   - allowEmptyMedia: boolean (default false)
 *   - maxEntries / maxEntryBytes / maxTotalBytes / maxJsonBytes
 */
export async function importProjectArchiveFromFile(dataDir, zipPath, opts = {}) {
  const conflictPolicy = opts.conflictPolicy === 'error' ? 'error' : 'remap';
  const maxEntries = Number(opts.maxEntries) || DEFAULT_MAX_ENTRIES;
  const maxEntryBytes = Number(opts.maxEntryBytes) || DEFAULT_MAX_ENTRY_BYTES;
  const maxTotalBytes = Number(opts.maxTotalBytes) || DEFAULT_MAX_TOTAL_BYTES;
  const maxJsonBytes = Number(opts.maxJsonBytes) || DEFAULT_MAX_JSON_BYTES;

  const absZip = path.resolve(zipPath);
  if (!fs.existsSync(absZip)) {
    return { ok: false, status: 404, error: 'ARCHIVE_NOT_FOUND', message: `归档文件不存在：${absZip}` };
  }
  const zipStat = fs.lstatSync(absZip);
  if (!zipStat.isFile()) {
    return { ok: false, status: 400, error: 'ARCHIVE_NOT_REGULAR_FILE', message: '归档路径不是常规文件' };
  }

  const stagingRoot = path.resolve(dataDir, '.archive-staging', `imp_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`);
  const extractDir = path.join(stagingRoot, 'extract');
  const backupDir = path.join(stagingRoot, 'backups');
  fs.mkdirSync(extractDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  const realExtractRoot = fs.realpathSync(extractDir);
  const journal = { backups: [], createdFiles: [], createdDirs: [] };
  let committed = false;
  let fd = null;

  try {
    // Stage 1: Parse ZIP CD & stream-extract with full zip-slip / symlink / bomb guards
    fd = fs.openSync(absZip, 'r');
    const entries = parseZipCentralDirectory(fd, zipStat.size, { maxEntries, maxEntryBytes, maxTotalBytes });
    const extractedList = [];
    let totalExtractedBytes = 0;

    for (const entry of entries) {
      const destPath = path.resolve(realExtractRoot, ...entry.parts);
      if (!destPath.startsWith(realExtractRoot + path.sep)) {
        throw makeArchiveError('ZIP_SLIP_ESCAPED_STAGING', `zip-slip 越界拦截：${entry.path}`, 400);
      }
      const res = await extractZipEntryToFile(fd, entry, destPath, {
        maxEntryBytes,
        maxRemainingBytes: maxTotalBytes - totalExtractedBytes,
      });
      totalExtractedBytes += res.size;
      extractedList.push(res);
    }

    fs.closeSync(fd);
    fd = null;

    // Stage 2: Verify manifest format, version, per-file sha256/crc32/size, totalSha256
    const manifest = validateExtractedManifest(extractDir, extractedList, { maxJsonBytes, allowEmptyMedia: opts.allowEmptyMedia });

    const sourceIdRaw = String(manifest.sourceProject?.id || 'imported_project').trim();
    const sourceIdChk = validateProjectId(sourceIdRaw);
    if (!sourceIdChk.ok) {
      throw makeArchiveError('ARCHIVE_BAD_SOURCE_PROJECT_ID', sourceIdChk.error, 400);
    }
    const sourceProjectId = sourceIdChk.value;

    const existing = listExistingProjects(dataDir);
    let requestedTargetId = sourceProjectId;
    if (opts.targetProjectId) {
      const tChk = validateProjectId(opts.targetProjectId);
      if (!tChk.ok) throw makeArchiveError('INVALID_TARGET_PROJECT_ID', tChk.error, 400);
      requestedTargetId = tChk.value;
    }

    const sourceTitle = String(manifest.sourceProject?.title || '').trim();
    const normalizedTitle = sourceTitle.toLowerCase();
    const idConflict = existing.ids.has(requestedTargetId);
    const titleConflict = Boolean(normalizedTitle && existing.titles.has(normalizedTitle));

    let targetProjectId = requestedTargetId;
    if (idConflict || titleConflict) {
      if (conflictPolicy === 'error') {
        throw makeArchiveError(
          idConflict ? 'PROJECT_ALREADY_EXISTS' : 'PROJECT_TITLE_CONFLICT',
          idConflict
            ? `项目 ID 已存在（拒绝覆盖）：${requestedTargetId}`
            : `同名项目已存在（拒绝覆盖）：${sourceTitle}`,
          409,
          { conflictingProjectId: idConflict ? requestedTargetId : existing.titles.get(normalizedTitle) }
        );
      }
      if (idConflict) {
        targetProjectId = generateUniqueProjectId(requestedTargetId, existing.ids);
      } else if (titleConflict && !opts.targetProjectId) {
        targetProjectId = generateUniqueProjectId(requestedTargetId, existing.ids);
      }
    }

    // Load core JSONs from staging to compute consistent ID map
    const readStagedJson = (archivePath) => {
      const p = path.join(extractDir, archivePath);
      if (!fs.existsSync(p)) return null;
      const st = fs.statSync(p);
      if (st.size > maxJsonBytes) {
        throw makeArchiveError('ARCHIVE_JSON_TOO_LARGE', `JSON 文件超过上限：${archivePath}`, 413);
      }
      return parseJsonSafe(fs.readFileSync(p, 'utf-8'));
    };

    const rawProjectDoc = readStagedJson('project/project.json') || {
      version: '2.0.0',
      id: sourceProjectId,
      title: sourceTitle || sourceProjectId,
      nodes: [],
      edges: [],
      timelineOrder: [],
    };
    const rawTasksWrap = readStagedJson('runtime/agent-tasks.json');
    const rawTasks = Array.isArray(rawTasksWrap?.tasks) ? rawTasksWrap.tasks : [];
    const rawEvents = readStagedJson('runtime/agent-events.json');
    const projectEvents = Array.isArray(rawEvents) ? rawEvents : [];

    // Load existing global task/event IDs to prevent collisions
    const tasksPath = path.resolve(dataDir, 'agent-tasks.json');
    const existingTasksState = fs.existsSync(tasksPath)
      ? parseJsonSafe(fs.readFileSync(tasksPath, 'utf-8'))
      : { tasks: [] };
    const existingTasksList = Array.isArray(existingTasksState?.tasks) ? existingTasksState.tasks : [];
    const existingTaskIds = new Set(existingTasksList.map((t) => t?.taskId || t?.id).filter(Boolean));

    const eventsPath = path.resolve(dataDir, 'agent-events.json');
    const existingEventsList = fs.existsSync(eventsPath)
      ? parseJsonSafe(fs.readFileSync(eventsPath, 'utf-8'))
      : [];
    const safeExistingEvents = Array.isArray(existingEventsList) ? existingEventsList : [];
    const existingEventIds = new Set(safeExistingEvents.map((e) => e?.id).filter(Boolean));

    const idMap = buildIdMap({
      sourceProjectId,
      targetProjectId,
      projectDoc: rawProjectDoc,
      projectTasks: rawTasks,
      projectEvents,
      existingTaskIds,
      existingEventIds,
      forceRemapIds: Boolean(opts.remapIds),
    });

    // Stage 3: Journaled transactional commit
    const targetProjectDir = path.resolve(dataDir, 'projects', targetProjectId);
    if (fs.existsSync(targetProjectDir)) {
      throw makeArchiveError('PROJECT_ALREADY_EXISTS', `目标项目目录已存在（拒绝覆盖）：${targetProjectId}`, 409);
    }

    const projectsParentDir = path.resolve(dataDir, 'projects');
    if (!fs.existsSync(projectsParentDir)) {
      fs.mkdirSync(projectsParentDir, { recursive: true });
      journal.createdDirs.push({ path: projectsParentDir, forceTree: false });
    }
    fs.mkdirSync(targetProjectDir, { recursive: true });
    journal.createdDirs.push({ path: targetProjectDir, forceTree: true });

    const injectFailureAt = typeof opts._injectFailureAt === 'string' ? opts._injectFailureAt : '';
    if (injectFailureAt === 'after_project_dir') {
      throw makeArchiveError('INJECTED_FAILURE', '模拟导入中途失败（after_project_dir）', 500);
    }

    // 3a. Commit project/* JSON files
    let wroteProjectJson = false;
    for (const item of extractedList) {
      if (!item.path.startsWith('project/')) continue;
      const relName = item.path.slice('project/'.length);
      const data = readStagedJson(item.path);
      const transformed = applyIdMapToJson(item.path, data, idMap);
      const dest = path.resolve(targetProjectDir, relName);
      if (!dest.startsWith(targetProjectDir + path.sep)) {
        throw makeArchiveError('ZIP_SLIP_TARGET', `越界写入被拦截：${item.path}`, 400);
      }
      atomicWriteJson(dest, transformed);
      journal.createdFiles.push(dest);
      if (item.path === 'project/project.json') wroteProjectJson = true;
    }

    if (!wroteProjectJson) {
      const transformed = applyIdMapToProjectDoc(rawProjectDoc, idMap);
      const dest = path.join(targetProjectDir, 'project.json');
      atomicWriteJson(dest, transformed);
      journal.createdFiles.push(dest);
    }

    if (injectFailureAt === 'after_project_json') {
      throw makeArchiveError('INJECTED_FAILURE', '模拟导入中途失败（after_project_json）', 500);
    }

    // 3b. Commit media/* & bridge/* files
    for (const item of extractedList) {
      if (!item.path.startsWith('media/') && !item.path.startsWith('bridge/')) continue;
      const src = path.join(extractDir, item.path);
      const dest = path.resolve(targetProjectDir, item.path);
      if (!dest.startsWith(targetProjectDir + path.sep)) {
        throw makeArchiveError('ZIP_SLIP_TARGET', `越界写入被拦截：${item.path}`, 400);
      }
      copyOrMoveFile(src, dest);
      journal.createdFiles.push(dest);
    }

    if (injectFailureAt === 'after_media') {
      throw makeArchiveError('INJECTED_FAILURE', '模拟导入中途失败（after_media）', 500);
    }

    // 3c. Commit sidecars/*
    for (const item of extractedList) {
      const spec = SIDECAR_BY_ARCHIVE_PATH.get(item.path);
      if (!spec) continue;
      const scDir = path.resolve(dataDir, spec.dir);
      if (!fs.existsSync(scDir)) {
        fs.mkdirSync(scDir, { recursive: true });
        journal.createdDirs.push({ path: scDir, forceTree: false });
      }
      const scPath = path.join(scDir, `${targetProjectId}.json`);
      if (fs.existsSync(scPath)) {
        throw makeArchiveError('SIDECAR_ALREADY_EXISTS', `侧车文件已存在（拒绝覆盖）：${scPath}`, 409);
      }
      const data = readStagedJson(item.path);
      const transformed = applyIdMapToJson(item.path, data, idMap);
      atomicWriteJson(scPath, transformed);
      journal.createdFiles.push(scPath);
    }

    if (injectFailureAt === 'after_sidecars') {
      throw makeArchiveError('INJECTED_FAILURE', '模拟导入中途失败（after_sidecars）', 500);
    }

    // 3d. Commit runtime/agent-tasks.json (with exact pre-write backup!)
    if (rawTasks.length > 0) {
      const existed = fs.existsSync(tasksPath);
      const backupPath = path.join(backupDir, 'agent-tasks.json');
      if (existed) fs.copyFileSync(tasksPath, backupPath);
      journal.backups.push({ targetPath: tasksPath, existed, backupPath });

      const mappedTasks = rawTasks.map((t) => {
        if (!t || typeof t !== 'object') return t;
        const tid = t.taskId || t.id;
        const nextTid = tid ? (idMap.tasks[tid] || tid) : tid;
        return {
          ...t,
          ...(t.taskId !== undefined ? { taskId: nextTid } : {}),
          ...(t.id !== undefined ? { id: nextTid } : {}),
          projectId: targetProjectId,
          nodeId: t.nodeId ? (idMap.nodes[t.nodeId] || t.nodeId) : t.nodeId,
        };
      });
      atomicWriteJson(tasksPath, {
        ...(existingTasksState && typeof existingTasksState === 'object' ? existingTasksState : {}),
        tasks: [...existingTasksList, ...mappedTasks],
      });
    }

    // 3e. Commit runtime/agent-events.json (with exact pre-write backup!)
    if (projectEvents.length > 0) {
      const existed = fs.existsSync(eventsPath);
      const backupPath = path.join(backupDir, 'agent-events.json');
      if (existed) fs.copyFileSync(eventsPath, backupPath);
      journal.backups.push({ targetPath: eventsPath, existed, backupPath });

      const mappedEvents = projectEvents.map((ev) => {
        if (!ev || typeof ev !== 'object') return ev;
        return {
          ...ev,
          id: idMap.events[ev.id] || ev.id,
          projectId: targetProjectId,
          nodeId: ev.nodeId ? (idMap.nodes[ev.nodeId] || ev.nodeId) : ev.nodeId,
          taskId: ev.taskId ? (idMap.tasks[ev.taskId] || ev.taskId) : ev.taskId,
        };
      });
      atomicWriteJson(eventsPath, [...safeExistingEvents, ...mappedEvents]);
    }

    if (injectFailureAt === 'before_finalize') {
      throw makeArchiveError('INJECTED_FAILURE', '模拟导入中途失败（before_finalize）', 500);
    }

    // Final sanity check: project.json must exist and parse
    const finalDocPath = path.join(targetProjectDir, 'project.json');
    if (!fs.existsSync(finalDocPath)) {
      throw makeArchiveError('IMPORT_VERIFY_FAILED', '导入完成校验失败：project.json 缺失', 500);
    }
    parseJsonSafe(fs.readFileSync(finalDocPath, 'utf-8'));

    committed = true;
    return {
      ok: true,
      status: 201,
      format: ARCHIVE_FORMAT,
      version: ARCHIVE_VERSION,
      projectId: targetProjectId,
      sourceProjectId,
      remapped: idMap.remapped,
      idConflict,
      titleConflict,
      idMap,
      fileCount: manifest.files.length,
      totalSha256: manifest.totalSha256,
      summary: manifest.summary,
    };
  } catch (err) {
    if (!committed) {
      rollbackJournal(journal, backupDir);
    }
    return {
      ok: false,
      status: err.status || 400,
      error: err.code || 'ARCHIVE_IMPORT_FAILED',
      message: err.message,
      rolledBack: !committed,
      ...(err.conflictingProjectId ? { conflictingProjectId: err.conflictingProjectId } : {}),
    };
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    } catch { /* ignore */ }
    // Clean empty .archive-staging parent directory if no concurrent imports remain
    try {
      const stagingParent = path.resolve(dataDir, '.archive-staging');
      if (fs.existsSync(stagingParent) && fs.readdirSync(stagingParent).length === 0) {
        fs.rmdirSync(stagingParent);
      }
    } catch { /* ignore */ }
  }
}

/**
 * Helper to stream an incoming HTTP request body (application/zip / octet-stream) to a temp file
 * inside `<dataDir>/.archive-staging/` with a hard byte ceiling.
 */
export async function receiveArchiveUploadToTempFile(req, dataDir, { maxBytes = 512 * 1024 * 1024 } = {}) {
  const stagingParent = path.resolve(dataDir, '.archive-staging');
  fs.mkdirSync(stagingParent, { recursive: true });
  const tmpPath = path.join(stagingParent, `upload_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.zip`);
  const ws = fs.createWriteStream(tmpPath, { flags: 'wx' });
  let size = 0;

  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) {
        throw makeArchiveError('ARCHIVE_UPLOAD_TOO_LARGE', `上传归档超过上限（${maxBytes} bytes）`, 413);
      }
      if (!ws.write(chunk)) {
        await once(ws, 'drain');
      }
    }
    ws.end();
    await once(ws, 'finish');
    if (size === 0) {
      throw makeArchiveError('ARCHIVE_UPLOAD_EMPTY', '上传归档内容为空', 400);
    }
    return { ok: true, path: tmpPath, size };
  } catch (err) {
    ws.destroy();
    fs.rmSync(tmpPath, { force: true });
    return { ok: false, status: err.status || 400, error: err.code || 'ARCHIVE_UPLOAD_FAILED', message: err.message };
  }
}

/**
 * Resolve a safe archive path inside `<dataDir>/archives/` (prevents arbitrary file reads over HTTP).
 */
export function resolveSafeArchiveFilePath(dataDir, rawRelPath) {
  const chk = validateArchiveEntryPath(String(rawRelPath || '').replace(/^archives\//, ''));
  if (!chk.ok) return { ok: false, error: chk.error };
  const root = path.resolve(dataDir, 'archives');
  const candidate = path.resolve(root, ...chk.parts);
  if (!candidate.startsWith(root + path.sep)) return { ok: false, error: 'ARCHIVE_PATH_OUT_OF_BOUNDS' };
  if (!fs.existsSync(candidate)) return { ok: false, error: 'ARCHIVE_NOT_FOUND', status: 404 };
  const realRoot = fs.realpathSync(root);
  const realTarget = fs.realpathSync(candidate);
  if (!realTarget.startsWith(realRoot + path.sep)) return { ok: false, error: 'SYMLINK_FORBIDDEN' };
  return { ok: true, path: realTarget };
}
