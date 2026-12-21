import { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, protocol, session } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createReadStream, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolveSafeMediaPath } from './security';

protocol.registerSchemesAsPrivileged([
  { scheme: 'reelnode-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

let mainWindow: BrowserWindow | null = null;
let currentProjectRoot = path.join(app.getPath('userData'), 'projects');
const isMac = process.platform === 'darwin';
const secretFile = () => path.join(app.getPath('userData'), 'reelnode-secrets.bin');

function maskKey(k: string): string {
  const t = (k || '').trim();
  if (!t) return '';
  return t.length <= 6 ? '****' : `****${t.slice(-4)}`;
}

async function atomicWriteFile(filePath: string, data: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${Date.now()}.tmp`;
  const handle = await fs.open(tmpPath, 'w');
  try {
    await handle.writeFile(data, 'utf-8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmpPath, filePath);
}

function registerMediaProtocol(): void {
  protocol.handle('reelnode-media', async (request) => {
    const url = new URL(request.url);
    const rel = `${url.hostname}${url.pathname}`;
    const safePath = resolveSafeMediaPath(currentProjectRoot, rel);
    if (!safePath) return new Response('Forbidden', { status: 403 });
    try {
      const stat = statSync(safePath);
      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
        const start = match && match[1] ? parseInt(match[1], 10) : 0;
        const end = match && match[2] ? Math.min(parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
        if (start >= stat.size || start > end) {
          return new Response('Range Not Satisfiable', { status: 416 });
        }
        const stream = createReadStream(safePath, { start, end });
        return new Response(stream as unknown as BodyInit, {
          status: 206,
          headers: {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
          },
        });
      }
      const stream = createReadStream(safePath);
      return new Response(stream as unknown as BodyInit, {
        status: 200,
        headers: { 'Content-Length': String(stat.size), 'Accept-Ranges': 'bytes' },
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  });
}

function createWindow(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: reelnode-media:; media-src 'self' blob: reelnode-media:; connect-src 'self' https://generativelanguage.googleapis.com https://api.openai.com;"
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
    if (devUrl && url.startsWith(devUrl)) return;
    if (url.startsWith('file://')) return;
    event.preventDefault();
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) void mainWindow.loadURL(devUrl);
  else void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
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

// IPC: 主进程代发 AI 请求（强制 x-goog-api-key 请求头，绝不拼在 URL 查询参数里）
ipcMain.handle('ai:request', async (_evt, req: { url: string; method?: string; body?: unknown; provider?: 'gemini' | 'openai' }) => {
  let secrets: Record<string, string> = {};
  if (safeStorage.isEncryptionAvailable()) {
    try { secrets = JSON.parse(safeStorage.decryptString(await fs.readFile(secretFile()))); } catch { /* none */ }
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (req.provider === 'openai' && secrets.openaiKey) {
    headers.Authorization = `Bearer ${secrets.openaiKey}`;
  } else if (secrets.geminiKey) {
    headers['x-goog-api-key'] = secrets.geminiKey;
  }
  const res = await fetch(req.url, {
    method: req.method || 'POST',
    headers,
    body: req.body ? JSON.stringify(req.body) : undefined,
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
});

// IPC: 原子写入项目文件 + 滚动 .autosave/ 备份
ipcMain.handle('project:saveAtomic', async (_evt, filePath: string, content: string) => {
  await atomicWriteFile(filePath, content);
  const autosaveDir = path.join(path.dirname(filePath), '.autosave');
  const backupPath = path.join(autosaveDir, `autosave-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  await atomicWriteFile(backupPath, content);
  currentProjectRoot = path.dirname(filePath);
  return { ok: true, filePath };
});

ipcMain.handle('project:saveDialog', async (_evt, content: string, defaultName = 'reelnode-project.json') => {
  const result = await dialog.showSaveDialog({
    title: '保存 ReelNode 项目',
    defaultPath: path.basename(defaultName),
    filters: [{ name: 'ReelNode 项目文件', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { saved: false };
  await atomicWriteFile(result.filePath, content);
  currentProjectRoot = path.dirname(result.filePath);
  return { saved: true, filePath: result.filePath };
});

ipcMain.handle('project:openDialog', async () => {
  const result = await dialog.showOpenDialog({
    title: '打开 ReelNode 项目',
    properties: ['openFile'],
    filters: [{ name: 'ReelNode 项目文件', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const content = await fs.readFile(result.filePaths[0], 'utf-8');
  currentProjectRoot = path.dirname(result.filePaths[0]);
  return { filePath: result.filePaths[0], content };
});

// IPC: FFmpeg 导出管线（使用打包在 asarUnpack 的 ffmpeg-static）
ipcMain.handle('export:renderMp4', async (_evt, args: string[], outputPath: string) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ffmpegPath: string = require('ffmpeg-static');
  if (!ffmpegPath) return { ok: false, error: '未找到内置 FFmpeg 可执行文件' };
  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath.replace('app.asar', 'app.asar.unpacked'), [...args, outputPath]);
    let stderr = '';
    proc.stderr.on('data', (chunk) => { stderr += String(chunk); });
    proc.on('close', (code) => resolve(code === 0 ? { ok: true, outputPath } : { ok: false, error: stderr.slice(-400) }));
    proc.on('error', (err) => resolve({ ok: false, error: err.message }));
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
