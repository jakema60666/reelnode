import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

import {
  SAMPLE_STRUCTURED_SCRIPT,
  parseStructuredScript,
  buildCanvasGraphFromStructured,
  normalizeEntityKey,
} from '../src/core/scriptImporter.js';
import { spawn } from 'node:child_process';
import net from 'node:net';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r53-'));
}

function httpJson(url, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(data) });
          } catch (err) {
            reject(new Error(`Invalid JSON (${res.statusCode}): ${data}`));
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('r53: parses multi-scene, multi-character, multi-shot sample with order & refs', () => {
  const res = parseStructuredScript(SAMPLE_STRUCTURED_SCRIPT);
  assert.equal(res.ok, true);

  // Deduplicated counts: 林默/林 默/林默（阿默） -> 1, 苏晴 -> 1, 神秘人 -> 1
  assert.equal(res.characters.length, 3);
  // 第1场 雨夜巷口 - 夜 & 第3场 雨夜巷口 - 夜 merged -> 1, 废旧仓库 -> 1, 天台 -> 1
  assert.equal(res.scenes.length, 3);
  // Shots 1..5 in original order
  assert.equal(res.shots.length, 5);
  assert.deepEqual(
    res.shots.map((s) => s.order),
    [1, 2, 3, 4, 5]
  );
  assert.deepEqual(
    res.shots.map((s) => s.number),
    [1, 2, 3, 4, 5]
  );
  // sourceLine strictly ascending
  for (let i = 1; i < res.shots.length; i += 1) {
    assert.ok(res.shots[i].sourceLine > res.shots[i - 1].sourceLine);
  }

  const linMo = res.characters.find((c) => c.name === '林默');
  assert.ok(linMo, '应提取角色 林默');
  assert.equal(linMo.age, '28岁');
  assert.ok(linMo.appearance.includes('短发'));
  assert.ok(linMo.outfit.includes('风衣'));
  assert.ok(linMo.aliases.includes('阿默'), '应合并别名 阿默');
  assert.ok(linMo.dialogues.length >= 3, '合并后不得丢失任何台词');
  assert.ok(linMo.sceneIds.length >= 2, '应保留全部出场场景引用');
  assert.ok(linMo.shotIds.length >= 2, '应保留全部出场分镜引用');

  // Verify scene merge preserved shotIds from both 第1场 and 第3场
  const alley = res.scenes.find((s) => s.location.includes('雨夜巷口'));
  assert.ok(alley);
  assert.equal(alley.time, '夜');
  assert.ok(alley.shotIds.includes('shot_1') && alley.shotIds.includes('shot_5'));
  assert.ok(alley.characterIds.includes(linMo.id));
});

test('r53: emits explicit warnings for missing fields & unrecognized lines (zero silent drop)', () => {
  const res = parseStructuredScript(SAMPLE_STRUCTURED_SCRIPT);
  const codes = new Set(res.warnings.map((w) => w.code));

  assert.ok(codes.has('MERGED_CHARACTER'), '应记录角色去重合并提示');
  assert.ok(codes.has('MERGED_SCENE'), '应记录场景去重合并提示');
  assert.ok(codes.has('MISSING_CHARACTER_AGE'), '神秘人缺少年龄应提示');
  assert.ok(codes.has('MISSING_CHARACTER_APPEARANCE'), '神秘人缺少外观应提示');
  assert.ok(codes.has('MISSING_SCENE_TIME'), '天台缺少时间应提示');
  assert.ok(codes.has('UNATTRIBUTED_DIALOGUE'), '未署名引语对白应提示');
  assert.ok(codes.has('UNRECOGNIZED_LINE'), '无法识别段落应明确提示且不得静默丢弃');

  assert.ok(res.unrecognizedLines.length >= 1);
  assert.ok(res.unrecognizedLines[0].text.includes('未能直接识别'));
  assert.ok(res.unrecognizedLines[0].line > 0);
});

test('r53: handles English INT./EXT. format and empty shot detection', () => {
  const eng = [
    'INT. COFFEE SHOP - DAY',
    'Character: Alice (30 yo, tall, red coat)',
    'Shot 1 MCU push 3s',
    'Alice (smiling): Long time no see.',
    'Shot 2 CU',
    'EXT. - NIGHT',
  ].join('\n');

  const res = parseStructuredScript(eng);
  assert.equal(res.scenes.length, 2);
  assert.equal(res.scenes[0].intExt, 'INT');
  assert.equal(res.scenes[0].location, 'COFFEE SHOP');
  assert.equal(res.scenes[0].time, 'DAY');
  assert.equal(res.shots.length, 2);
  assert.equal(res.shots[0].dialogues[0].speaker, 'Alice');
  assert.equal(res.characters[0].age, '30岁');

  const codes = new Set(res.warnings.map((w) => w.code));
  assert.ok(codes.has('EMPTY_SHOT'), '无画面无对白的空镜头应提示 EMPTY_SHOT');
  assert.ok(codes.has('MISSING_SCENE_LOCATION'), '缺地点的场景应提示 MISSING_SCENE_LOCATION');
});

test('r53: buildCanvasGraphFromStructured creates cards, refs, edges and merges existing slots', () => {
  const parsed = parseStructuredScript(SAMPLE_STRUCTURED_SCRIPT);
  const existingNodes = [
    {
      id: 'existing_char_lin',
      type: 'character_card',
      x: 10,
      y: 10,
      title: '林默 · 角色卡',
      data: { slotTag: '林默' },
    },
  ];

  const graph = buildCanvasGraphFromStructured(parsed, {
    ratio: '3:4',
    mergeExisting: true,
    existingNodes,
    idPrefix: 'test_si',
  });

  assert.equal(graph.ok, true);
  assert.deepEqual(graph.reusedCharacterNodeIds, ['existing_char_lin']);
  assert.equal(graph.stats.createdCharacterNodes, parsed.characters.length - 1);
  assert.equal(graph.stats.createdSceneNodes, parsed.scenes.length);
  assert.ok(graph.nodes.some((n) => n.type === 'script'));
  assert.ok(graph.edges.some((e) => e.from === 'existing_char_lin'), '应连线复用已有角色卡');
  assert.equal(normalizeEntityKey(' 林 默（阿默） '), '林默');
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function waitForServer(url, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await httpJson(url);
      if (r.status > 0) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Server failed to start within timeout');
}

test('r53: HTTP API /api/script/parse & /api/script/import persist atomically in isolated DATA_DIR', async () => {
  const tmpDir = makeTempDir();
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  let child;
  try {
    child = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
      env: { ...process.env, DATA_DIR: tmpDir, PORT: String(port), HOST: '127.0.0.1' },
      stdio: 'ignore',
    });
    await waitForServer(`${base}/api/health`);

    // Empty text rejected
    const bad = await httpJson(`${base}/api/script/parse`, 'POST', { text: '   ' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, 'EMPTY_SCRIPT_TEXT');

    // Parse endpoint
    const parsed = await httpJson(`${base}/api/script/parse`, 'POST', {
      text: SAMPLE_STRUCTURED_SCRIPT,
    });
    assert.equal(parsed.status, 200);
    assert.equal(parsed.json.ok, true);
    assert.equal(parsed.json.characters.length, 3);
    assert.equal(parsed.json.scenes.length, 3);
    assert.equal(parsed.json.shots.length, 5);
    assert.ok(parsed.json.unrecognizedLines.length >= 1);

    // Import endpoint (atomic persist)
    const imp = await httpJson(`${base}/api/script/import`, 'POST', {
      projectId: 'jb1_test_proj',
      text: SAMPLE_STRUCTURED_SCRIPT,
      ratio: '3:4',
      mergeExisting: true,
      persist: true,
    });
    assert.equal(imp.status, 200);
    assert.equal(imp.json.ok, true);
    assert.equal(imp.json.persisted, true);
    assert.ok(imp.json.totalNodes > 0);
    assert.ok(imp.json.totalEdges > 0);

    // Invalid projectId rejected safely
    const badProj = await httpJson(`${base}/api/script/import`, 'POST', {
      projectId: '../escape',
      text: SAMPLE_STRUCTURED_SCRIPT,
    });
    assert.equal(badProj.status, 400);
  } finally {
    if (child && !child.killed) {
      child.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 200));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r53: frontend static wiring contract (#btnScriptImport & #scriptImportModal)', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'reelnode-mvp.html'), 'utf-8');
  assert.ok(html.includes('id="btnScriptImport"'), '缺少 #btnScriptImport');
  assert.ok(html.includes('id="scriptImportModal"'), '缺少 #scriptImportModal');
  assert.ok(html.includes('./canvas/mvp-script-importer.css'), '缺少 mvp-script-importer.css 引用');
  assert.ok(html.includes('./canvas/mvp-script-importer.js'), '缺少 mvp-script-importer.js 引用');
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'canvas/mvp-script-importer.js')));
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'canvas/mvp-script-importer.css')));
});
