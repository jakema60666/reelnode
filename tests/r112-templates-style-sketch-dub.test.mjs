/**
 * ReelNode R112 — canvas templates (skeleton save + per-episode
 * instantiate with cast/style/voice swap, version + slot validation),
 * style reference image as typed dispatch reference beside style-pack
 * text injection, sketch storyboard (pencil panels + five-colour
 * annotations + bubbles + legend, optional mode beside contact
 * sheet), multilingual dub tracks + lip-sync markers + SRT export.
 * Real HTTP, real dispatch prepare, real files on disk.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  createCanvasTemplate, validateCanvasTemplate, instantiateCanvasTemplate,
} from '../src/core/canvasTemplates.js';
import { normalizeStyleReference, compileStyleReferenceDeclaration } from '../src/core/styleReference.js';
import {
  resolveStoryboardMode, compileSketchStoryboard, renderSketchStoryboardSvg,
  SKETCH_ANNOTATION_COLORS,
} from '../src/core/storyboardSheet.js';
import { normalizeDubTracks, buildSrt, compileDubDispatch, formatSrtTimestamp } from '../src/core/multilingualDub.js';
import { normalizeBlockingTable } from '../src/core/blockingStage.js';
import { prepareBridgeDispatchPrompt } from '../server/webBridge.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

const canvasInput = () => ({
  id: 'manju-episode',
  name: '漫剧单集骨架',
  scriptMode: 'field',
  storyboardMode: 'sketch',
  stylePackId: 'guoman_3d_default',
  nodes: [
    {
      id: 'heroine_card', type: 'character_card', position: { x: 10, y: 20 },
      data: {
        characterId: 'song_zhixia', name: '宋知夏', lock: '蓝灰衬衫低马尾',
        voiceDescription: 'calm young female', voiceId: 'old-voice',
        outputPath: '/tmp/old-take.png', approval: { role: 'user', approved: true },
        status: 'done', stale: true,
      },
    },
    {
      id: 'seg1', type: 'video', position: { x: 400, y: 20 },
      data: { prompt: '走入桌边', jobId: 'job-old', reviewDecision: 'approve' },
    },
  ],
  edges: [{ id: 'e1', source: 'heroine_card', target: 'seg1' }],
});

const shots = () => ([
  { scene: '堂屋', shotSize: '中景', subject: '宋知夏', action: '攥盐纸包站在门边', camera: '缓推', lighting: '窗光侧打', dialogue: '先把账算清。' },
  { scene: '堂屋', shotSize: '近景', subject: '刘长贵', action: '端搪瓷缸居高临下', camera: '固定', lighting: '顶光压脸', dialogue: '你再说一遍？' },
  { scene: '堂屋', shotSize: '特写', subject: '宋知夏', action: '把纸包拍在八仙桌上', camera: '快速推近', lighting: '侧光勾边', dialogue: '四百二十六块八，一分不少。' },
  { scene: '堂屋', shotSize: '双人中景', subject: '宋知夏与刘长贵', action: '隔桌对峙', camera: '横移', lighting: '油灯暖光', dialogue: '' },
  { scene: '堂屋', shotSize: '近景', subject: '宋知夏', action: '抬眼直视', camera: '缓慢环绕', lighting: '面部补光', dialogue: '今天就结清。' },
]);

const dubInput = () => ({
  sourceLanguage: 'zh',
  languages: ['en', 'ja'],
  characters: [
    { id: 'song_zhixia', name: '宋知夏', voiceId: 'tts-song-zh', voice_audio_url: 'https://example.invalid/song.wav' },
    { id: 'liu_changgui', name: '刘长贵', voiceId: '', voice_audio_url: '' },
  ],
  lines: [
    {
      id: 'l1', speakerId: 'song_zhixia', startSec: 0, endSec: 2.4, text: '先把账算清。',
      translations: { en: 'Settle the account first.', ja: 'まず帳簿をはっきりさせて。' },
    },
    {
      id: 'l2', speakerId: 'liu_changgui', startSec: 2.6, endSec: 4.2, text: '你再说一遍？',
      translations: { en: { text: 'Say that again?', ttsVoiceId: 'tts-liu-en' } },
    },
  ],
});

test('templates: skeleton strips volatile state, cast slots derived', () => {
  const built = createCanvasTemplate(canvasInput());
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  const tpl = built.template;
  assert.equal(tpl.schemaVersion, 1);
  assert.equal(tpl.castSlots.length, 1);
  assert.equal(tpl.castSlots[0].slotId, 'song_zhixia');
  const heroine = tpl.nodes.find((n) => n.id === 'heroine_card');
  assert.equal(heroine.data.outputPath, undefined, '产物不进模板');
  assert.equal(heroine.data.approval, undefined, '审片批准不进模板');
  assert.equal(heroine.data.status, undefined);
  assert.equal(heroine.data.stale, undefined);
  assert.equal(tpl.nodes[1].data.jobId, undefined);
  assert.equal(validateCanvasTemplate(tpl).ok, true);
  const badVersion = validateCanvasTemplate({ ...tpl, schemaVersion: 99 });
  assert.equal(badVersion.ok, false);
  assert.equal(badVersion.errors[0].code, 'TEMPLATE_VERSION_UNSUPPORTED');
  const dangling = createCanvasTemplate({ nodes: [{ id: 'a', type: 'video', data: {} }], edges: [{ source: 'a', target: 'ghost' }] });
  assert.equal(dangling.ok, false);
  assert.ok(dangling.errors.some((e) => e.code === 'TEMPLATE_EDGE_DANGLING'));
});

test('templates: instantiate swaps cast/style/voice, remaps ids, validates slots', () => {
  const tpl = createCanvasTemplate(canvasInput()).template;
  const out = instantiateCanvasTemplate(tpl, {
    episodeId: 'ep002',
    title: '第二集',
    stylePackId: 'hanman_thick_paint',
    cast: {
      song_zhixia: {
        characterId: 'lin_xiaoman', name: '林小满', lock: '红棉袄双辫',
        voiceDescription: 'bright young female', ttsVoiceId: 'tts-lin-01',
        referenceAudioUrl: 'https://example.invalid/lin.wav',
      },
    },
  });
  assert.equal(out.ok, true, JSON.stringify(out.errors));
  assert.equal(out.episode.stylePackId, 'hanman_thick_paint');
  assert.equal(out.episode.storyboardMode, 'sketch');
  assert.equal(out.episode.templateRef.templateVersion, tpl.version);
  const heroine = out.episode.nodes.find((n) => n.id === 'ep002__heroine_card');
  assert.equal(heroine.data.name, '林小满');
  assert.equal(heroine.data.characterId, 'lin_xiaoman');
  assert.equal(heroine.data.ttsVoiceId, 'tts-lin-01');
  assert.equal(heroine.data.voice_audio_url, 'https://example.invalid/lin.wav');
  assert.equal(out.episode.edges[0].source, 'ep002__heroine_card');
  assert.equal(out.episode.edges[0].target, 'ep002__seg1');
  assert.equal(out.warnings.length, 0);

  const unbound = instantiateCanvasTemplate(tpl, { episodeId: 'ep003', cast: {} });
  assert.equal(unbound.ok, false);
  assert.ok(unbound.errors.some((e) => e.code === 'TEMPLATE_CAST_SLOT_UNBOUND'));
  const unknown = instantiateCanvasTemplate(tpl, {
    episodeId: 'ep003',
    cast: { song_zhixia: { name: '林小满' }, ghost: { name: '幽灵' } },
  });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.errors.some((e) => e.code === 'TEMPLATE_CAST_SLOT_UNKNOWN'));
  const unlocked = instantiateCanvasTemplate(tpl, {
    episodeId: 'ep004', cast: { song_zhixia: { name: '林小满' } },
  });
  assert.equal(unlocked.ok, true);
  assert.ok(unlocked.warnings.some((w) => w.code === 'TEMPLATE_VOICE_UNLOCKED'));
});

test('sketch storyboard: five colours, bubbles, legend, SVG page', () => {
  assert.equal(resolveStoryboardMode('sketch', ''), 'sketch');
  assert.equal(resolveStoryboardMode('sheet', 'sketch'), 'sketch', '段级覆盖项目级');
  assert.equal(resolveStoryboardMode('bogus', ''), 'off');
  const compiled = compileSketchStoryboard({ shots: shots(), references: [{ name: '宋知夏角色卡' }] });
  assert.equal(compiled.ok, true, JSON.stringify(compiled));
  assert.equal(compiled.pageCount, 1);
  const page = compiled.pages[0];
  assert.equal(page.cellCount, 5);
  assert.match(page.prompt, /黑白铅笔素描/);
  assert.match(page.prompt, /红字批注动作/);
  assert.match(page.prompt, /蓝字批注运镜/);
  assert.match(page.prompt, /绿字批注构图/);
  assert.match(page.prompt, /橙字批注灯光/);
  assert.match(page.prompt, /紫字批注声音/);
  assert.match(page.prompt, /气泡框写台词原文「四百二十六块八，一分不少。」/);
  assert.match(page.prompt, /页脚一整条图例/);
  assert.match(page.prompt, /@图片1\[宋知夏角色卡\]/);
  assert.equal(page.cells[2].annotations.camera, '快速推近');
  assert.equal(page.legend.length, 5);
  const svg = renderSketchStoryboardSvg(page, { title: 'SEG1 素描故事板' });
  assert.match(svg, /^<svg /);
  for (const c of SKETCH_ANNOTATION_COLORS) assert.ok(svg.includes(c.hex), c.key);
  assert.match(svg, /四百二十六块八/);
  assert.match(svg, /格号\/气泡/);
  assert.match(svg, /不入画/);
  assert.ok((svg.match(/font-weight="800"/g) || []).length >= 5, '五格格号');
});

test('style reference: typed dispatch reference beside text injection', () => {
  const normalized = normalizeStyleReference({ url: 'https://example.invalid/style.png', name: '国漫厚涂参考' });
  assert.equal(normalized.ok, true);
  assert.equal(normalized.reference.type, 'style_reference');
  assert.match(compileStyleReferenceDeclaration(4, { stylePackName: '国漫3D默认' }), /\[图4\]为风格参考图/);
  assert.match(compileStyleReferenceDeclaration(4), /只借它的渲染画风/);
  assert.equal(normalizeStyleReference(true).ok, false);
  assert.equal(normalizeStyleReference(null).requested, false);

  const table = normalizeBlockingTable({
    sceneId: 'tangwu', segmentId: 'SEG1',
    coordinateSystem: {
      origin: '八仙桌中心',
      anchors: [{ id: 'table', name: '八仙桌', x: 0, z: 0 }],
      entrances: [], fixedProps: ['八仙桌'],
    },
    camera: { id: 'cam', x: 0, z: 6, y: 1.6, yawDeg: 180, fovDeg: 45 },
    placements: [
      { characterId: 'song_zhixia', name: '宋知夏', x: -1.5, z: 1, facingDeg: 90, anchorId: 'table', anchorSide: 'left', along: 0.3, posture: 'stand', task: '攥盐纸包' },
      { characterId: 'liu_changgui', name: '刘长贵', x: 0.8, z: -0.9, facingDeg: -60, anchorId: 'table', anchorSide: 'back', along: 0.6, posture: 'sit', task: '端搪瓷缸' },
    ],
    axis: { aId: 'song_zhixia', bId: 'liu_changgui' },
  });
  const out = prepareBridgeDispatchPrompt({
    kind: 'video',
    prompt: '宋知夏走入桌边开口。',
    blocking: table,
    stylePackId: 'guoman_3d_default',
    styleReference: { url: 'https://example.invalid/style.png', name: '国漫厚涂参考' },
    referenceOrder: [
      { type: 'character', id: 'card_song', name: '宋知夏', url: 'https://example.invalid/song.png' },
    ],
    previs: { durationSec: 6, videoPath: '/tmp/SEG1-previs.mp4' },
  }, 'flow', 'mp4', { injectStyle: true });
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 900));
  const types = out.referenceOrder.map((e) => e.type);
  assert.equal(types[0], 'framing_shot');
  const styleIdx = types.indexOf('style_reference');
  assert.ok(styleIdx > types.indexOf('blocking_map'), `风格参考在俯视图之后 ${types}`);
  assert.equal(types[types.length - 1], 'previs_video', '预演视频仍末位');
  assert.equal(out.styleReference.slot, styleIdx + 1);
  assert.match(out.finalPrompt, new RegExp(`【风格参考图】\\[图${styleIdx + 1}\\]`));
  assert.match(out.finalPrompt, /只借它的渲染画风、色板、线条与质感，不借其中的人物长相/);
  assert.match(out.finalPrompt, /画风/, '画风文字注入并存');
  assert.equal(out.previs.video.slot, types.length, '预演槽位已重编号');
  assert.match(out.finalPrompt, new RegExp(`参考附件第${types.length}个`));

  const missing = prepareBridgeDispatchPrompt({
    kind: 'image', prompt: 'x', styleReference: true,
  }, 'nano-banana-3-web', 'png');
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'STYLE_REFERENCE_MISSING');

  const sketchImg = prepareBridgeDispatchPrompt({
    kind: 'image', prompt: '', storyboardMode: 'sketch', storyboardShots: shots(),
    storyboardTitle: 'SEG1 素描故事板',
  }, 'nano-banana-3-web', 'png');
  assert.equal(sketchImg.ok, true, JSON.stringify(sketchImg).slice(0, 600));
  assert.equal(sketchImg.storyboardMode, 'sketch');
  assert.equal(sketchImg.storyboardSheet.variant, 'sketch');
  assert.match(sketchImg.finalPrompt, /五色小字批注/);
  assert.ok(sketchImg.storyboardSheet.svg.includes('#d92b2b'));
  assert.ok(sketchImg.storyboardSheet.svgDataUri.startsWith('data:image/svg+xml;base64,'));

  const sketchVideoNoApproval = prepareBridgeDispatchPrompt({
    kind: 'video', prompt: 'x', storyboardMode: 'sketch',
    storyboardSheet: { image: { path: '/tmp/sketch.png' } },
  }, 'flow', 'mp4');
  assert.equal(sketchVideoNoApproval.ok, false);
  assert.equal(sketchVideoNoApproval.code, 'STORYBOARD_APPROVAL_REQUIRED');
  const sketchVideo = prepareBridgeDispatchPrompt({
    kind: 'video', prompt: '按板生成。', storyboardMode: 'sketch',
    storyboardSheet: { image: { path: '/tmp/sketch.png' }, approval: { role: 'user', approved: true } },
  }, 'flow', 'mp4', { humanConfirmationVerified: true });
  assert.equal(sketchVideo.ok, true, JSON.stringify(sketchVideo).slice(0, 600));
  assert.equal(sketchVideo.referenceOrder[0].role, 'sketch_storyboard');
  assert.match(sketchVideo.finalPrompt, /按格号顺序切换为连续全画幅；五色批注、格号、气泡与图例是指令，不入画/);
});

test('dub: tracks, voice binding resolution, lip-sync, SRT', () => {
  const dub = normalizeDubTracks(dubInput());
  assert.equal(dub.ok, true, JSON.stringify(dub.errors));
  const [l1, l2] = dub.lines;
  assert.equal(l1.tracks.en.ttsVoiceId, 'tts-song-zh', '角色 voiceId 兜底');
  assert.equal(l1.tracks.en.referenceAudioUrl, 'https://example.invalid/song.wav');
  assert.equal(l1.tracks.ja.voiceLocked, true);
  assert.ok(l1.tracks.en.lipSyncMarkers.length >= 3);
  assert.equal(l1.tracks.en.lipSyncMarkers[0].mouth, 'open');
  assert.equal(l1.tracks.en.lipSyncMarkers.at(-1).t, 2.4);
  assert.equal(l2.tracks.en.ttsVoiceId, 'tts-liu-en', '语言级覆盖');
  assert.equal(l2.tracks.ja.status, 'missing_translation');
  assert.ok(dub.warnings.some((w) => w.code === 'DUB_TRANSLATION_MISSING' && w.language === 'ja'));

  assert.equal(formatSrtTimestamp(3661.5), '01:01:01,500');
  const en = buildSrt(dub, 'en');
  assert.equal(en.cueCount, 2);
  assert.equal(en.missing, 0);
  assert.match(en.srt, /^1\n00:00:00,000 --> 00:00:02,400\n宋知夏：Settle the account first\./);
  assert.match(en.srt, /2\n00:00:02,600 --> 00:00:04,200\n刘长贵：Say that again\?/);
  const ja = buildSrt(dub, 'ja');
  assert.equal(ja.cueCount, 1);
  assert.equal(ja.missing, 1, '缺译跳过不冒充');
  const jaFallback = buildSrt(dub, 'ja', { fallbackToSource: true });
  assert.equal(jaFallback.cueCount, 2);

  const disp = compileDubDispatch(dub, 'l1', 'en');
  assert.equal(disp.ok, true);
  assert.equal(disp.ttsVoiceId, 'tts-song-zh');
  assert.deepEqual(disp.referenceAudioUrls, ['https://example.invalid/song.wav']);
  assert.ok(disp.lipSyncMarkers.length >= 3);
  const missing = compileDubDispatch(dub, 'l2', 'ja');
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'DUB_TRANSLATION_MISSING');
  const strict = normalizeDubTracks({ ...dubInput(), requireComplete: true });
  assert.equal(strict.ok, false);
  const badTiming = normalizeDubTracks({ lines: [{ id: 'x', startSec: 3, endSec: 2, text: 'hi' }] });
  assert.equal(badTiming.ok, false);
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, LOOPBACK, () => { const a = srv.address(); srv.close(() => resolve(a.port)); });
    srv.on('error', reject);
  });
}

test('HTTP: templates save/list/instantiate + sketch + dub SRT files', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reelnode-r112-http-'));
  const port = await getFreePort();
  const proc = spawn(process.execPath, [path.join(REPO_ROOT, 'server/index.mjs')], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOST: LOOPBACK, PORT: String(port), DATA_DIR: dataDir, REELNODE_ACCESS_TOKEN: '', REELNODE_CORS_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://${LOOPBACK}:${port}`;
  const post = async (url, body) => {
    const res = await fetch(`${base}${url}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    for (let i = 0; i < 80; i += 1) {
      try { const r = await fetch(`${base}/api/templates`); if (r.ok) break; } catch (_) {}
      await new Promise((r) => setTimeout(r, 120));
    }
    const saved = await post('/api/templates', canvasInput());
    assert.equal(saved.status, 200, JSON.stringify(saved.json).slice(0, 500));
    assert.equal(saved.json.template.version, 1);
    const savedAgain = await post('/api/templates', canvasInput());
    assert.equal(savedAgain.json.template.version, 2, '同 id 重存版本+1');
    const list = await (await fetch(`${base}/api/templates`)).json();
    assert.equal(list.templates.length, 1);
    assert.equal(list.templates[0].castSlots[0].slotId, 'song_zhixia');

    const conflict = await post('/api/templates/instantiate', {
      templateId: 'manju-episode', expectedVersion: 1, episodeId: 'ep002',
      cast: { song_zhixia: { name: '林小满' } },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.error, 'TEMPLATE_VERSION_CONFLICT');

    const inst = await post('/api/templates/instantiate', {
      templateId: 'manju-episode', expectedVersion: 2, episodeId: 'ep002',
      cast: { song_zhixia: { characterId: 'lin_xiaoman', name: '林小满', ttsVoiceId: 'tts-lin-01' } },
    });
    assert.equal(inst.status, 200, JSON.stringify(inst.json).slice(0, 600));
    assert.equal(inst.json.episode.nodes[0].data.name, '林小满');
    assert.equal(inst.json.episode.templateRef.templateVersion, 2);
    assert.ok(fs.existsSync(path.join(dataDir, 'canvas-templates.json')));

    const sketch = await post('/api/storyboard/sketch', {
      projectId: 'r112', segmentId: 'SEG1', shots: shots(), title: 'SEG1 素描故事板',
    });
    assert.equal(sketch.status, 200, JSON.stringify(sketch.json).slice(0, 500));
    assert.equal(sketch.json.cellCount, 5);
    assert.ok(fs.existsSync(sketch.json.svgPath));
    assert.match(fs.readFileSync(sketch.json.svgPath, 'utf-8'), /四百二十六块八/);

    const tracks = await post('/api/dub/tracks', dubInput());
    assert.equal(tracks.status, 200);
    assert.equal(tracks.json.lines[0].tracks.en.ttsVoiceId, 'tts-song-zh');

    const srt = await post('/api/dub/srt', { ...dubInput(), projectId: 'r112', language: 'en' });
    assert.equal(srt.status, 200, JSON.stringify(srt.json).slice(0, 500));
    assert.equal(srt.json.cueCount, 2);
    assert.ok(fs.existsSync(srt.json.srtPath));
    assert.match(fs.readFileSync(srt.json.srtPath, 'utf-8'), /Settle the account first/);

    const disp = await post('/api/dub/dispatch', { ...dubInput(), lineId: 'l2', language: 'ja' });
    assert.equal(disp.status, 422);
    assert.equal(disp.json.code, 'DUB_TRANSLATION_MISSING');

    const bridge = await post('/api/bridge/dispatch', {
      projectId: 'r112', targetId: 'seg1_img', kind: 'image',
      prompt: '堂屋对峙，宋知夏攥纸包。',
      styleReference: { url: 'https://example.invalid/style.png', name: '国漫厚涂参考' },
    });
    assert.equal(bridge.json.ok, true, JSON.stringify(bridge.json).slice(0, 700));
    assert.ok(bridge.json.referenceOrder.some((e) => e.type === 'style_reference' && e.bound));
    assert.equal(bridge.json.job.styleReference.name, '国漫厚涂参考');
    assert.match(bridge.json.finalPrompt, /【风格参考图】/);
  } finally {
    proc.kill('SIGKILL');
  }
});
