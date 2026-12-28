import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runStdioMcp(dataDir, requests) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server/mcp.mjs'], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATA_DIR: dataDir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      const lines = stdout
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      resolve({ code, lines, stderr });
    });
    for (const req of requests) {
      child.stdin.write(`${JSON.stringify(req)}\n`);
    }
    child.stdin.end();
  });
}

function parseToolPayload(resp) {
  const txt = resp?.result?.content?.[0]?.text || '{}';
  return JSON.parse(txt);
}

test('Round 31: stdio MCP exposes 39 tools with R30 stems, preserves warnings on upsert, diffs speaker-scoped STALE, and renders MP4', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-r31-mcp-'));
  const projectId = 'ep31-mcp-smoke';
  const projDir = path.join(tmp, 'projects', projectId);
  fs.mkdirSync(path.join(projDir, 'media'), { recursive: true });
  fs.mkdirSync(path.join(projDir, 'audio'), { recursive: true });

  // Synthesize tiny clips and stems via FFmpeg
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=navy:s=180x320:d=1.5:r=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(projDir, 'media', 'shot_001.mp4')], { stdio: 'ignore' });
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=darkgreen:s=180x320:d=1.5:r=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(projDir, 'media', 'shot_002.mp4')], { stdio: 'ignore' });
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.0', '-ar', '44100', '-ac', '2', path.join(projDir, 'audio', 'dialogue.wav')], { stdio: 'ignore' });
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=2.5', '-ar', '44100', '-ac', '2', path.join(projDir, 'audio', 'ambience.wav')], { stdio: 'ignore' });
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3.5', '-ar', '44100', '-ac', '2', path.join(projDir, 'audio', 'bgm.wav')], { stdio: 'ignore' });

  const baseSpec = {
    version: '1.0',
    projectId,
    title: 'R31 Smoke',
    aspectRatio: '9:16',
    characters: [
      { id: 'char_a', name: '林雪', voiceId: 'v_linxue', voiceMode: 'vc_convert', refAudioPath: 'audio/dialogue.wav' },
      { id: 'char_b', name: '周辰', voiceId: 'v_zhouchen', voiceMode: 'tts_lipsync', refAudioPath: 'audio/dialogue.wav' },
    ],
    shots: [
      { shotId: 'shot_001', sceneId: 'scene_01', durationSec: 2, visualPrompt: 'Close-up in rain', speakerId: 'char_a', dialogue: '你好。' },
      { shotId: 'shot_002', sceneId: 'scene_01', durationSec: 1, visualPrompt: 'Wide street view', speakerId: 'char_b', dialogue: '今天晚上我们必须立刻赶到机场接人不能再拖延了。' },
    ],
  };

  const nextSpec = structuredClone(baseSpec);
  nextSpec.characters[0].refAudioPath = 'audio/dialogue_v2.wav';

  try {
    const res = await runStdioMcp(tmp, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'episode_spec_upsert', arguments: { projectId, spec: baseSpec } },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'episode_spec_diff', arguments: { projectId, nextSpec } },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'render_episode_mp4',
          arguments: {
            projectId,
            outputName: 'ep31_mcp_final',
            aspectRatio: '9:16',
            subtitleMode: 'soft',
            clips: [
              { filePath: 'media/shot_001.mp4', durationSec: 1.5 },
              { filePath: 'media/shot_002.mp4', durationSec: 1.5 },
            ],
            captions: [
              { startSec: 0, endSec: 1.4, text: '你好。' },
              { startSec: 1.5, endSec: 2.8, text: '赶快出发。' },
            ],
            dialogueStemPath: 'audio/dialogue.wav',
            dialogueVolume: 1.0,
            ambienceStemPath: 'audio/ambience.wav',
            ambienceVolume: 0.6,
            bgmPath: 'audio/bgm.wav',
            bgmVolume: 0.3,
          },
        },
      },
    ]);

    assert.equal(res.code, 0);
    assert.equal(res.lines.length, 5);

    const tools = res.lines[1]?.result?.tools || [];
    assert.equal(tools.length, 39);

    const expectedStemProps = ['dialogueStemPath', 'dialogueVolume', 'ambienceStemPath', 'ambienceVolume', 'bgmPath', 'bgmVolume'];
    for (const toolName of ['render_episode_mp4', 'render_plan_preview']) {
      const tool = tools.find((t) => t.name === toolName);
      assert.ok(tool, `Missing tool ${toolName}`);
      for (const prop of expectedStemProps) {
        assert.ok(prop in (tool.inputSchema?.properties || {}), `${toolName} missing ${prop}`);
      }
    }

    const upsert = parseToolPayload(res.lines[2]);
    assert.equal(upsert.ok, true);
    assert.equal(upsert.revision, 1);
    assert.ok(Array.isArray(upsert.warnings), 'episode_spec_upsert must preserve warnings array');
    assert.ok(
      upsert.warnings.some((w) => w.code === 'DIALOGUE_TOO_FAST_SWALLOW_RISK' && w.shotId === 'shot_002'),
      'Expected DIALOGUE_TOO_FAST_SWALLOW_RISK warning for shot_002',
    );

    const diffPayload = parseToolPayload(res.lines[3]);
    assert.equal(diffPayload.ok, true);
    const diff = diffPayload.diff || diffPayload;
    assert.equal(diff.impact, 'partial');
    assert.deepEqual(diff.unchangedShots, ['shot_002']);
    assert.equal(diff.staleTargets.length, 1);
    assert.equal(diff.staleTargets[0].shotId, 'shot_001');
    assert.deepEqual(diff.staleTargets[0].targets, ['audio', 'lipsync']);

    const render = parseToolPayload(res.lines[4]);
    assert.equal(render.ok, true);
    assert.ok(render.bytes > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Round 31: studio-r18.js exposes optional R30 stem controls and omits empty paths', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'canvas/studio-r18.js'), 'utf8');
  for (const id of [
    'r18DialogueStemPath',
    'r18DialogueVolume',
    'r18AmbienceStemPath',
    'r18AmbienceVolume',
    'r18BgmPath',
    'r18BgmVolume',
    'r18RenderPlanBtn',
    'r18RenderMp4Btn',
  ]) {
    assert.ok(src.includes(id), `studio-r18.js missing control #${id}`);
  }
  assert.ok(src.includes('if (dialogueStemPath)'), 'dialogueStemPath should be omitted when empty');
  assert.ok(src.includes('if (ambienceStemPath)'), 'ambienceStemPath should be omitted when empty');
  assert.ok(src.includes('if (bgmPath)'), 'bgmPath should be omitted when empty');
});
