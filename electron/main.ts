import { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, protocol, session } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import {
  atomicWriteFile,
  fetchPinnedAiRequest,
  getMediaMimeType,
  isAllowedNavigationUrl,
  isAuthorizedPath,
  parseByteRange,
  resolveSafeMediaPath,
  validateAiRequestInput,
  validateRenderMp4Request,
} from './security';

protocol.registerSchemesAsPrivileged([
  { scheme: 'reelnode-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

let mainWindow: BrowserWindow | null = null;
const defaultProjectsRoot = path.join(app.getPath('userData'), 'projects');
let currentProjectRoot = defaultProjectsRoot;
const authorizedDirs = new Set<string>([path.resolve(defaultProjectsRoot)]);
const isMac = process.platform === 'darwin';
const secretFile = () => path.join(app.getPath('userData'), 'reelnode-secrets.bin');
const LOCAL_SERVER_BASE = 'http://127.0.0.1:8787';

function addAuthorizedDir(dirPath: string): void {
  if (!dirPath) return;
  authorizedDirs.add(path.resolve(dirPath));
}

function getAuthorizedDirs(): string[] {
  const dirs = new Set<string>(authorizedDirs);
  if (currentProjectRoot) dirs.add(path.resolve(currentProjectRoot));
  return Array.from(dirs);
}

function maskKey(k: string): string {
  const t = (k || '').trim();
  if (!t) return '';
  return t.length <= 6 ? '****' : `****${t.slice(-4)}`;
}

async function probeLocalCanvasServer(baseUrl = LOCAL_SERVER_BASE, timeoutMs = 600): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/api/health`, { method: 'GET', signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function findBundledCanvasFile(): string | null {
  const candidates = [
    path.join(__dirname, '../reelnode-mvp.html'),
    path.join(app.getAppPath(), 'reelnode-mvp.html'),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function registerMediaProtocol(): void {
  protocol.handle('reelnode-media', async (request) => {
    const baseHeaders = {
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox',
    };
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(request.url);
    } catch {
      return new Response('Bad Request', { status: 400, headers: baseHeaders });
    }
    const rel = `${parsedUrl.hostname}${parsedUrl.pathname}`;
    const safePath = resolveSafeMediaPath(currentProjectRoot, rel);
    if (!safePath) return new Response('Forbidden', { status: 403, headers: baseHeaders });
    try {
      const stat = statSync(safePath);
      if (!stat.isFile()) {
        return new Response('Not Found', { status: 404, headers: baseHeaders });
      }
      const mimeType = getMediaMimeType(safePath);
      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const parsedRange = parseByteRange(rangeHeader, stat.size);
        if (!parsedRange.ok) {
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: {
              ...baseHeaders,
              'Content-Range': parsedRange.contentRange,
            },
          });
        }
        const { start, end } = parsedRange;
        const stream = createReadStream(safePath, { start, end });
        return new Response(stream as unknown as BodyInit, {
          status: 206,
          headers: {
            ...baseHeaders,
            'Content-Type': mimeType,
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
          },
        });
      }
      const stream = createReadStream(safePath);
      return new Response(stream as unknown as BodyInit, {
        status: 200,
        headers: {
          ...baseHeaders,
          'Content-Type': mimeType,
          'Content-Length': String(stat.size),
          'Accept-Ranges': 'bytes',
        },
      });
    } catch {
      return new Response('Not Found', { status: 404, headers: baseHeaders });
    }
  });
}

async function loadPrimaryCanvas(win: BrowserWindow): Promise<void> {
  const overrideUrl = String(process.env.REELNODE_CANVAS_URL || '').trim();
  if (overrideUrl) {
    await win.loadURL(overrideUrl);
    return;
  }
  const serverAlive = await probeLocalCanvasServer(LOCAL_SERVER_BASE, 600);
  if (serverAlive) {
    await win.loadURL(`${LOCAL_SERVER_BASE}/reelnode-mvp.html`);
    return;
  }
  const bundledMvp = findBundledCanvasFile();
  if (bundledMvp) {
    await win.loadFile(bundledMvp);
    return;
  }
  await win.loadFile(path.join(__dirname, '../dist/index.html'));
}

function createWindow(): void {
  const overrideOrigin = (() => {
    try {
      const raw = String(process.env.REELNODE_CANVAS_URL || '').trim();
      return raw ? new URL(raw).origin : '';
    } catch {
      return '';
    }
  })();
  const connectSrcParts = [
    "'self'",
    LOCAL_SERVER_BASE,
    'https://generativelanguage.googleapis.com',
    'https://api.openai.com',
    ...(overrideOrigin ? [overrideOrigin] : []),
  ];

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: reelnode-media:; media-src 'self' blob: reelnode-media:; connect-src ${connectSrcParts.join(' ')};`,
        ],
      },
    });
  });

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#111216',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    const allowedOrigins = [LOCAL_SERVER_BASE];
    if (devUrl) allowedOrigins.push(devUrl);
    if (overrideOrigin) allowedOrigins.push(overrideOrigin);
    const allowedFileRoots = [app.getAppPath(), path.resolve(__dirname, '..')];
    if (isAllowedNavigationUrl(url, { allowedOrigins, allowedFileRoots })) return;
    event.preventDefault();
  });

  void loadPrimaryCanvas(mainWindow);
}

// IPC: 安全加密保存 API Key（绝不向渲染进程回传明文 Key）
ipcMain.handle('secrets:save', async (_evt, config: Record<string, string>) => {
  if (!safeStorage.isEncryptionAvailable()) {
    return { ok: false, error: '当前系统不支持 safeStorage 加密存储' };
  }
  const encrypted = safeStorage.encryptString(JSON.stringify(config || {}));
  await fs.writeFile(secretFile(), encrypted);
  return {
    ok: true,
    hasGeminiKey: Boolean(config?.geminiKey?.trim()),
    geminiKeyMasked: maskKey(config?.geminiKey || ''),
  };
});

ipcMain.handle('secrets:status', async () => {
  if (!safeStorage.isEncryptionAvailable()) return { hasGeminiKey: false, geminiKeyMasked: '' };
  try {
    const raw = safeStorage.decryptString(await fs.readFile(secretFile()));
    const parsed = JSON.parse(raw);
    return {
      hasGeminiKey: Boolean(parsed?.geminiKey?.trim()),
      geminiKeyMasked: maskKey(parsed?.geminiKey || ''),
    };
  } catch {
    return { hasGeminiKey: false, geminiKeyMasked: '' };
  }
});

// IPC: 主进程代发 AI 请求（严格官方 host + provider 匹配 + DNS 钉扎 + 禁重定向 + 超时与响应体上限）
ipcMain.handle('ai:request', async (_evt, req: { url: string; method?: string; body?: unknown; provider?: 'gemini' | 'openai' }) => {
  const valid = validateAiRequestInput(req);
  if (!valid.ok) {
    return { ok: false, status: 400, text: '', error: valid.error };
  }
  let secrets: Record<string, string> = {};
  if (safeStorage.isEncryptionAvailable()) {
    try { secrets = JSON.parse(safeStorage.decryptString(await fs.readFile(secretFile()))); } catch { /* none */ }
  }
  const apiKey = valid.provider === 'openai' ? (secrets.openaiKey || '') : (secrets.geminiKey || '');
  return fetchPinnedAiRequest(req, {
    apiKey,
    timeoutMs: 60000,
    maxBytes: 8 * 1024 * 1024,
  });
});

// IPC: 原子写入项目文件（仅限授权目录内 .json，symlink/realpath 防逃逸）+ 滚动 .autosave/ 备份
ipcMain.handle('project:saveAtomic', async (_evt, filePath: string, content: string) => {
  const check = isAuthorizedPath(filePath, getAuthorizedDirs(), {
    requireExists: false,
    allowedExts: ['.json'],
  });
  if (!check.ok) {
    return { ok: false, error: `SAVE_PATH_REJECTED: ${check.error}` };
  }
  try {
    await atomicWriteFile(check.realPath, String(content ?? ''), 0o600);
    const autosaveDir = path.join(path.dirname(check.realPath), '.autosave');
    const backupPath = path.join(autosaveDir, `autosave-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    await atomicWriteFile(backupPath, String(content ?? ''), 0o600);
    currentProjectRoot = path.dirname(check.realPath);
    addAuthorizedDir(currentProjectRoot);
    return { ok: true, filePath: check.realPath };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
});

ipcMain.handle('project:saveDialog', async (_evt, content: string, defaultName = 'reelnode-project.json') => {
  const result = await dialog.showSaveDialog({
    title: '保存 ReelNode 项目',
    defaultPath: path.basename(defaultName),
    filters: [{ name: 'ReelNode 项目文件', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { saved: false };
  const targetDir = path.dirname(result.filePath);
  const check = isAuthorizedPath(result.filePath, [targetDir], {
    requireExists: false,
    allowedExts: ['.json'],
  });
  if (!check.ok) {
    return { saved: false, error: `SAVE_PATH_REJECTED: ${check.error}` };
  }
  const safeDir = path.dirname(check.realPath);
  addAuthorizedDir(safeDir);
  await atomicWriteFile(check.realPath, String(content ?? ''), 0o600);
  currentProjectRoot = safeDir;
  return { saved: true, filePath: check.realPath };
});

ipcMain.handle('project:openDialog', async () => {
  const result = await dialog.showOpenDialog({
    title: '打开 ReelNode 项目',
    properties: ['openFile'],
    filters: [{ name: 'ReelNode 项目文件', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const targetPath = result.filePaths[0];
  const targetDir = path.dirname(targetPath);
  const check = isAuthorizedPath(targetPath, [targetDir], {
    requireExists: true,
    allowedExts: ['.json'],
  });
  if (!check.ok) {
    return { ok: false, error: `OPEN_PATH_REJECTED: ${check.error}` };
  }
  const safeDir = path.dirname(check.realPath);
  addAuthorizedDir(safeDir);
  const content = await fs.readFile(check.realPath, 'utf-8');
  currentProjectRoot = safeDir;
  return { filePath: check.realPath, content };
});

// IPC: FFmpeg 导出管线（仅接受结构化参数，禁止透传任意 args）
ipcMain.handle('export:renderMp4', async (_evt, reqOrArgs: unknown, legacyOutputPath?: unknown) => {
  const validated = validateRenderMp4Request(reqOrArgs, getAuthorizedDirs(), legacyOutputPath);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ffmpegStatic: string | null = require('ffmpeg-static');
  if (!ffmpegStatic) return { ok: false, error: '未找到内置 FFmpeg 可执行文件' };
  const ffmpegBin = ffmpegStatic.replace('app.asar', 'app.asar.unpacked');
  await fs.mkdir(path.dirname(validated.outputPath), { recursive: true });

  return new Promise((resolve) => {
    const child = spawn(ffmpegBin, validated.ffmpegArgs, {
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    let stderr = '';
    const maxStderr = 65536;
    const timer = setTimeout(() => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { /* ignore */ }
    }, 300000);
    if (typeof timer.unref === 'function') timer.unref();

    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
      if (stderr.length > maxStderr) stderr = stderr.slice(stderr.length - maxStderr);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? { ok: true, outputPath: validated.outputPath } : { ok: false, error: stderr.slice(-400) });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });
  });
});

app.whenReady().then(() => {
  registerMediaProtocol();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
