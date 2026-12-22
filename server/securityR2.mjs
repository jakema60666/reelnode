import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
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
  const mediaRoot = path.resolve(dataDir, 'projects', pCheck.value, 'media');
  const candidate = path.resolve(mediaRoot, ...safeParts);
  const realRoot = fs.existsSync(mediaRoot) ? fs.realpathSync(mediaRoot) : mediaRoot;
  if (!candidate.startsWith(mediaRoot + path.sep)) {
    return { ok: false, error: '越界路径被拦截' };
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

export async function assertSafeOutboundUrlWithDns(rawUrl, allowHosts = null) {
  const basic = assertSafeOutboundUrl(rawUrl, allowHosts);
  if (!basic.ok) return basic;
  if (net.isIP(basic.hostname)) return basic;
  try {
    const records = await dns.lookup(basic.hostname, { all: true });
    for (const r of records) {
      if (isBlockedIp(r.address)) {
        return { ok: false, error: `DNS 解析至受限内网 IP（${r.address}），已拦截` };
      }
    }
  } catch {
    return { ok: false, error: 'DNS 解析失败' };
  }
  return basic;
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
