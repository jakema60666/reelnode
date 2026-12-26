#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const TARGET_PATH = '/reelnode-mvp.html';
const FILE_URL = `file://${path.resolve(REPO_ROOT, 'reelnode-mvp.html')}`;
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 20000);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let pathname = decodeURIComponent(reqUrl.pathname);
        if (pathname === '/') pathname = TARGET_PATH;

        const resolved = path.resolve(rootDir, `.${pathname}`);
        if (!resolved.startsWith(rootDir + path.sep) && resolved !== rootDir) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }

        if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
          res.writeHead(404, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          });
          res.end('Not Found');
          return;
        }

        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          Pragma: 'no-cache',
          Expires: '0',
        });
        fs.createReadStream(resolved).pipe(res);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(String(err));
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, url: `http://127.0.0.1:${addr.port}${TARGET_PATH}` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
}

async function tryImport(pkg) {
  try {
    return await import(pkg);
  } catch {
    return null;
  }
}

function findSystemChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROMIUM_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForCondition(fn, label, timeoutMs = TIMEOUT_MS, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  while (Date.now() < deadline) {
    try {
      lastVal = await fn();
      if (lastVal) return lastVal;
    } catch {
      // keep polling until timeout
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timeout waiting for ${label} (last value: ${JSON.stringify(lastVal)})`);
}

// ---------- Mode A: Playwright / Playwright-Core ----------
async function runWithPlaywright(pw, url, driverName) {
  const browser = await pw.chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  const pageErrors = [];
  const consoleErrors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    page.on('pageerror', (err) => pageErrors.push(err?.message || String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
    await page.waitForSelector('.node', { timeout: TIMEOUT_MS });

    const initialCount = await page.locator('.node').count();
    assert.ok(initialCount > 0, `期望初始 .node 数量 > 0，实际为 ${initialCount}`);

    await page.click('[data-add="character_card"]');
    await waitForCondition(
      async () => (await page.locator('.node').count()) === initialCount + 1,
      `角色卡添加后节点数变为 ${initialCount + 1}`
    );
    const afterCharCount = await page.locator('.node').count();
    assert.equal(afterCharCount, initialCount + 1, `点击角色卡后节点数应为 ${initialCount + 1}，实际为 ${afterCharCount}`);

    await page.click('[data-add="scene_card"]');
    await waitForCondition(
      async () => (await page.locator('.node').count()) === initialCount + 2,
      `场景卡添加后节点数变为 ${initialCount + 2}`
    );
    const afterSceneCount = await page.locator('.node').count();
    assert.equal(afterSceneCount, initialCount + 2, `点击场景卡后节点数应为 ${initialCount + 2}，实际为 ${afterSceneCount}`);

    return { driverName, testedUrl: url, initialCount, afterCharCount, afterSceneCount, pageErrors, consoleErrors };
  } finally {
    await browser.close();
  }
}

// ---------- Mode B: Puppeteer / Puppeteer-Core ----------
async function runWithPuppeteer(pptr, url, driverName) {
  const executablePath = findSystemChrome() || undefined;
  const browser = await pptr.launch({
    headless: 'new',
    executablePath,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  const pageErrors = [];
  const consoleErrors = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    page.on('pageerror', (err) => pageErrors.push(err?.message || String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
    await page.waitForSelector('.node', { timeout: TIMEOUT_MS });

    const initialCount = await page.$$eval('.node', (els) => els.length);
    assert.ok(initialCount > 0, `期望初始 .node 数量 > 0，实际为 ${initialCount}`);

    await page.click('[data-add="character_card"]');
    await waitForCondition(
      async () => (await page.$$eval('.node', (els) => els.length)) === initialCount + 1,
      `角色卡添加后节点数变为 ${initialCount + 1}`
    );
    const afterCharCount = await page.$$eval('.node', (els) => els.length);
    assert.equal(afterCharCount, initialCount + 1, `点击角色卡后节点数应为 ${initialCount + 1}，实际为 ${afterCharCount}`);

    await page.click('[data-add="scene_card"]');
    await waitForCondition(
      async () => (await page.$$eval('.node', (els) => els.length)) === initialCount + 2,
      `场景卡添加后节点数变为 ${initialCount + 2}`
    );
    const afterSceneCount = await page.$$eval('.node', (els) => els.length);
    assert.equal(afterSceneCount, initialCount + 2, `点击场景卡后节点数应为 ${initialCount + 2}，实际为 ${afterSceneCount}`);

    return { driverName, testedUrl: url, initialCount, afterCharCount, afterSceneCount, pageErrors, consoleErrors };
  } finally {
    await browser.close();
  }
}

// ---------- Mode C: Zero-dependency native CDP fallback ----------
class MinimalWsClient {
  constructor(wsUrl) {
    this.wsUrl = new URL(wsUrl);
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.handlers = new Map();
    this.eventHandlers = [];
    this.nextId = 1;
    this.fragChunks = [];
    this.fragOpcode = 0;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const host = this.wsUrl.hostname;
      const port = Number(this.wsUrl.port || 80);
      const targetPath = `${this.wsUrl.pathname}${this.wsUrl.search}`;
      const key = crypto.randomBytes(16).toString('base64');

      const socket = net.createConnection({ host, port }, () => {
        socket.write(
          `GET ${targetPath} HTTP/1.1\r\n` +
            `Host: ${host}:${port}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`
        );
      });

      this.socket = socket;
      let upgraded = false;

      socket.on('error', (err) => {
        if (!upgraded) reject(err);
      });

      socket.on('data', (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        if (!upgraded) {
          const headerEnd = this.buffer.indexOf('\r\n\r\n');
          if (headerEnd === -1) return;
          const header = this.buffer.subarray(0, headerEnd).toString('utf8');
          if (!header.startsWith('HTTP/1.1 101')) {
            reject(new Error(`WebSocket upgrade failed: ${header.split('\r\n')[0]}`));
            socket.destroy();
            return;
          }
          this.buffer = this.buffer.subarray(headerEnd + 4);
          upgraded = true;
          resolve();
        }
        this.processFrames();
      });

      socket.on('close', () => {
        for (const [, p] of this.handlers) {
          p.reject(new Error('CDP WebSocket closed'));
        }
        this.handlers.clear();
      });
    });
  }

  processFrames() {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) return;

      let maskKey = null;
      if (masked) {
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      const payload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen));
      this.buffer = this.buffer.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i += 1) payload[i] ^= maskKey[i & 3];
      }

      if (opcode === 0x08) {
        this.close();
        return;
      }
      if (opcode === 0x09) {
        this.sendFrame(0x0a, payload);
        continue;
      }
      if (opcode === 0x0a) continue;

      if (opcode === 0x00) {
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks);
          const op = this.fragOpcode;
          this.fragChunks = [];
          this.fragOpcode = 0;
          if (op === 0x01) this.handleMessage(full.toString('utf8'));
        }
      } else if (!fin) {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
      } else if (opcode === 0x01) {
        this.handleMessage(payload.toString('utf8'));
      }
    }
  }

  handleMessage(text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.id && this.handlers.has(msg.id)) {
      const pending = this.handlers.get(msg.id);
      this.handlers.delete(msg.id);
      if (msg.error) pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else pending.resolve(msg.result);
      return;
    }
    if (msg.method) {
      for (const fn of this.eventHandlers) fn(msg);
    }
  }

  sendFrame(opcode, dataBuffer) {
    const len = dataBuffer.length;
    const mask = crypto.randomBytes(4);
    let header;
    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      mask.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      mask.copy(header, 10);
    }
    const maskedPayload = Buffer.alloc(len);
    for (let i = 0; i < len; i += 1) maskedPayload[i] = dataBuffer[i] ^ mask[i & 3];
    this.socket.write(Buffer.concat([header, maskedPayload]));
  }

  onEvent(fn) {
    this.eventHandlers.push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.handlers.set(id, { resolve, reject });
      const raw = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
      this.sendFrame(0x01, raw);
    });
  }

  close() {
    try {
      this.socket?.end();
      this.socket?.destroy();
    } catch {
      // ignore
    }
  }
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      })
      .on('error', reject);
  });
}

async function runWithNativeCdp(chromePath, url) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-smoke-'));
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  let ws = null;
  const pageErrors = [];
  const consoleErrors = [];
  let blockedByAdmin = false;
  let testedUrl = url;

  try {
    const wsPort = await new Promise((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for Chromium DevTools endpoint. stderr=${stderr}`)), TIMEOUT_MS);
      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
        const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Chromium exited prematurely with code ${code}. stderr=${stderr}`));
      });
    });

    const targets = await fetchJson(`http://127.0.0.1:${wsPort}/json/list`);
    const pageTarget = targets.find((t) => t.type === 'page');
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('Could not locate Chromium page target WebSocket URL');
    }

    ws = new MinimalWsClient(pageTarget.webSocketDebuggerUrl);
    await ws.connect();

    ws.onEvent((evt) => {
      if (evt.method === 'Runtime.exceptionThrown') {
        const d = evt.params?.exceptionDetails;
        pageErrors.push(d?.exception?.description || d?.text || 'Unknown exception');
      } else if (evt.method === 'Runtime.consoleAPICalled' && evt.params?.type === 'error') {
        const text = (evt.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text);
      } else if (evt.method === 'Network.loadingFailed' && evt.params?.errorText === 'net::ERR_BLOCKED_BY_ADMINISTRATOR') {
        blockedByAdmin = true;
      }
    });

    const evalJs = async (expression) => {
      const res = await ws.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval error');
      }
      return res.result?.value;
    };

    await ws.send('Page.enable');
    await ws.send('Runtime.enable');
    await ws.send('Network.enable');

    const startUrl = process.env.SMOKE_USE_FILE_URL === '1' ? FILE_URL : url;
    testedUrl = startUrl;
    await ws.send('Page.navigate', { url: startUrl });

    // If managed Chromium policy blocks loopback HTTP (e.g. sandboxed container), fall back to file://
    if (startUrl === url) {
      await sleep(800);
      if (blockedByAdmin) {
        console.log('[WARN] Chromium blocked http://127.0.0.1 via net::ERR_BLOCKED_BY_ADMINISTRATOR; falling back to file:// URL');
        testedUrl = FILE_URL;
        await ws.send('Page.navigate', { url: FILE_URL });
      }
    }

    await waitForCondition(
      () => evalJs(`document.querySelectorAll('.node').length > 0`),
      '初始 .node 渲染完成'
    );

    const initialCount = await evalJs(`document.querySelectorAll('.node').length`);
    assert.ok(initialCount > 0, `期望初始 .node 数量 > 0，实际为 ${initialCount}`);

    const charClicked = await evalJs(`(() => {
      const btn = document.querySelector('[data-add="character_card"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert.equal(charClicked, true, '未找到角色卡按钮 [data-add="character_card"]');

    await waitForCondition(
      async () => (await evalJs(`document.querySelectorAll('.node').length`)) === initialCount + 1,
      `角色卡添加后节点数变为 ${initialCount + 1}`
    );
    const afterCharCount = await evalJs(`document.querySelectorAll('.node').length`);
    assert.equal(afterCharCount, initialCount + 1, `点击角色卡后节点数应为 ${initialCount + 1}，实际为 ${afterCharCount}`);

    const sceneClicked = await evalJs(`(() => {
      const btn = document.querySelector('[data-add="scene_card"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert.equal(sceneClicked, true, '未找到场景卡按钮 [data-add="scene_card"]');

    await waitForCondition(
      async () => (await evalJs(`document.querySelectorAll('.node').length`)) === initialCount + 2,
      `场景卡添加后节点数变为 ${initialCount + 2}`
    );
    const afterSceneCount = await evalJs(`document.querySelectorAll('.node').length`);
    assert.equal(afterSceneCount, initialCount + 2, `点击场景卡后节点数应为 ${initialCount + 2}，实际为 ${afterSceneCount}`);

    return {
      driverName: `native-cdp (${chromePath})`,
      testedUrl,
      initialCount,
      afterCharCount,
      afterSceneCount,
      pageErrors,
      consoleErrors,
    };
  } finally {
    ws?.close();
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    await sleep(300);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function main() {
  const { server, port, url } = await startStaticServer(REPO_ROOT);
  console.log(`[smoke] Static server listening on http://127.0.0.1:${port} -> ${TARGET_PATH}`);

  try {
    let result;
    const pw = await tryImport('playwright');
    if (pw?.chromium) {
      result = await runWithPlaywright(pw, url, 'playwright');
    } else {
      const pwc = await tryImport('playwright-core');
      if (pwc?.chromium) {
        result = await runWithPlaywright(pwc, url, 'playwright-core');
      } else {
        const pptr = await tryImport('puppeteer');
        if (pptr?.default?.launch || pptr?.launch) {
          result = await runWithPuppeteer(pptr.default || pptr, url, 'puppeteer');
        } else {
          const pptrc = await tryImport('puppeteer-core');
          if (pptrc?.default?.launch || pptrc?.launch) {
            result = await runWithPuppeteer(pptrc.default || pptrc, url, 'puppeteer-core');
          } else {
            const chromePath = findSystemChrome();
            if (!chromePath) {
              throw new Error(
                '未找到可用的 playwright / playwright-core / puppeteer / puppeteer-core 或系统 Chromium。请安装 playwright 或设置 CHROME_PATH。'
              );
            }
            result = await runWithNativeCdp(chromePath, url);
          }
        }
      }
    }

    console.log(`[smoke] Driver: ${result.driverName}`);
    console.log(`[smoke] Tested URL: ${result.testedUrl}`);
    console.log(`[PASS] Initial .node count: ${result.initialCount} (> 0)`);
    console.log(`[PASS] After clicking [data-add="character_card"]: ${result.afterCharCount} (expected ${result.initialCount + 1})`);
    console.log(`[PASS] After clicking [data-add="scene_card"]: ${result.afterSceneCount} (expected ${result.initialCount + 2})`);
    console.log(`[INFO] console error count: ${result.consoleErrors.length}`);
    for (const msg of result.consoleErrors) {
      console.log(`  [console.error] ${msg}`);
    }
    assert.equal(
      result.pageErrors.length,
      0,
      `检测到 ${result.pageErrors.length} 个 pageerror: ${result.pageErrors.join(' | ')}`
    );
    console.log(`[PASS] pageerror count: 0`);
    console.log('[smoke] ALL CHECKS PASSED');
  } finally {
    await closeServer(server);
  }
}

main().catch((err) => {
  console.error('[FAIL] Browser smoke test failed:', err?.stack || err);
  process.exit(1);
});
