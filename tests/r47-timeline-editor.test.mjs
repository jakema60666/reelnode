import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import {
  createEmptyTimeline,
  addClip,
  removeClip,
  restoreClip,
  moveClip,
  trimClip,
  splitClipAtPlayhead,
  toggleTrackMute,
  toggleTrackLock,
  setZoom,
  secToPx,
  pxToSec,
  computeSnapPoints,
  applySnap,
  buildSubtitlesFromShots,
  importSubtitlesIntoTimeline,
  updateSubtitleClip,
  generateSrtFromTimeline,
  initTimelineFromEpisodeSpec,
  formatSrtTimestamp,
} from '../src/core/timelineEditor.js';
import {
  loadTimelineEditorState,
  saveTimelineEditorState,
  importSubtitlesToTimelineState,
  buildTimelineFfmpegCommand,
  startTimelineExportJob,
  getTimelineExportJob,
} from '../server/timelineExport.mjs';

function makeTmpDir(prefix = 'rn-r47-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Q1 core: multi-track CRUD, mute, lock, remove & restore', () => {
  let tl = createEmptyTimeline({ projectId: 'crud_demo' });
  assert.equal(tl.tracks.length, 4);
  assert.ok(tl.tracks.some((t) => t.type === 'subtitle'));

  const added = addClip(tl, {
    id: 'v1',
    trackId: 'track_video_1',
    startSec: 0,
    durationSec: 5,
    sourceInSec: 0,
    sourceOutSec: 5,
    label: '镜头 1',
    sourceRef: 'shot:1',
  });
  assert.equal(added.ok, true);
  tl = added.timeline;
  assert.equal(tl.clips.length, 1);

  const locked = toggleTrackLock(tl, 'track_video_1', true);
  assert.equal(locked.ok, true);
  const blockedMove = moveClip(locked.timeline, 'v1', 2);
  assert.equal(blockedMove.ok, false);
  assert.equal(blockedMove.error, 'CLIP_OR_TRACK_LOCKED');

  tl = toggleTrackLock(locked.timeline, 'track_video_1', false).timeline;
  tl = toggleTrackMute(tl, 'track_video_1', true).timeline;
  assert.equal(tl.tracks.find((t) => t.id === 'track_video_1').muted, true);

  const rm = removeClip(tl, 'v1');
  assert.equal(rm.ok, true);
  assert.equal(rm.timeline.clips.length, 0);
  assert.equal(rm.timeline.deletedClips.length, 1);

  const restored = restoreClip(rm.timeline);
  assert.equal(restored.ok, true);
  assert.equal(restored.timeline.clips.length, 1);
  assert.equal(restored.timeline.clips[0].id, 'v1');
});

test('Q1 core: drag move & magnetic snap (playhead, clip edge, whole seconds)', () => {
  let tl = createEmptyTimeline({ playheadSec: 3.5, snapThresholdSec: 0.25 });
  tl = addClip(tl, { id: 'c1', trackId: 'track_video_1', startSec: 0, durationSec: 2, label: 'A' }).timeline;
  tl = addClip(tl, { id: 'c2', trackId: 'track_video_1', startSec: 5, durationSec: 2, label: 'B' }).timeline;

  const pts = computeSnapPoints(tl, 'c2');
  assert.ok(pts.includes(2));
  assert.ok(pts.includes(3.5));
  assert.ok(pts.includes(4));

  const snapEdge = applySnap(2.12, pts, 0.2);
  assert.equal(snapEdge.snapped, true);
  assert.equal(snapEdge.sec, 2);

  const movedToPlayhead = moveClip(tl, 'c2', 3.42, { snap: true });
  assert.equal(movedToPlayhead.ok, true);
  assert.equal(movedToPlayhead.snapped, true);
  assert.equal(movedToPlayhead.clip.startSec, 3.5);

  const movedFree = moveClip(tl, 'c2', 3.42, { snap: false });
  assert.equal(movedFree.ok, true);
  assert.equal(movedFree.snapped, false);
  assert.equal(movedFree.clip.startSec, 3.42);
});

test('Q1 core: left/right edge trimming and bounds enforcement', () => {
  let tl = createEmptyTimeline({ snapEnabled: false });
  tl = addClip(tl, {
    id: 'v1',
    trackId: 'track_video_1',
    startSec: 2,
    durationSec: 4,
    sourceInSec: 1,
    sourceOutSec: 5,
    sourceMaxDurationSec: 8,
    label: 'Trim test',
  }).timeline;

  const trimL = trimClip(tl, 'v1', 'left', 3);
  assert.equal(trimL.ok, true);
  assert.equal(trimL.clip.startSec, 3);
  assert.equal(trimL.clip.durationSec, 3);
  assert.equal(trimL.clip.sourceInSec, 2);

  const trimR = trimClip(trimL.timeline, 'v1', 'right', 7.5);
  assert.equal(trimR.ok, true);
  assert.equal(trimR.clip.durationSec, 4.5);
  assert.equal(trimR.clip.sourceOutSec, 6.5);

  const clampedMin = trimClip(trimR.timeline, 'v1', 'right', 3.01);
  assert.equal(clampedMin.ok, true);
  assert.ok(clampedMin.clip.durationSec >= 0.1);
});

test('Q1 core: split clip at playhead preserves duration and source conservation', () => {
  let tl = createEmptyTimeline({ playheadSec: 3.2 });
  tl = addClip(tl, {
    id: 'sub1',
    trackId: 'track_sub_1',
    startSec: 1,
    durationSec: 5,
    sourceInSec: 0,
    sourceOutSec: 5,
    text: '台词分割测试',
    label: '台词分割测试',
  }).timeline;

  const splitOut = splitClipAtPlayhead(tl, 'sub1');
  assert.equal(splitOut.ok, true);
  const { leftClip, rightClip } = splitOut;
  assert.equal(Math.round((leftClip.durationSec + rightClip.durationSec) * 1000), 5000);
  assert.equal(leftClip.sourceOutSec, rightClip.sourceInSec);
  assert.equal(rightClip.startSec, Math.round((leftClip.startSec + leftClip.durationSec) * 1000) / 1000);

  const badSplit = splitClipAtPlayhead(tl, 'sub1', 0.5);
  assert.equal(badSplit.ok, false);
  assert.equal(badSplit.error, 'PLAYHEAD_NOT_INSIDE_CLIP');
});

test('Q1 core: zoom coordinate mapping', () => {
  const tl = setZoom(createEmptyTimeline(), 120).timeline;
  assert.equal(tl.zoomPxPerSec, 120);
  assert.equal(secToPx(2.5, tl.zoomPxPerSec), 300);
  assert.equal(pxToSec(300, tl.zoomPxPerSec), 2.5);
  assert.equal(formatSrtTimestamp(65.432), '00:01:05,432');
});

test('Q1 core: subtitle auto-generation from episodeSpec/shots, inline edit & SRT export', () => {
  const spec = {
    projectId: 'ep1',
    fps: 24,
    aspectRatio: '9:16',
    bgmPath: '/tmp/bgm.mp3',
    shots: [
      { id: 's1', title: '开场', durationSec: 3.5, dialogue: '你好，世界。', voiceBinding: { characterName: '林晚', durationSec: 3.2, audioPath: '/tmp/v1.wav' } },
      { id: 's2', title: '转场', durationSec: 4, dialogue: '我们出发吧！', speaker: '陆沉' },
    ],
  };

  let tl = initTimelineFromEpisodeSpec(spec);
  const subClips = tl.clips.filter((c) => c.trackId === 'track_sub_1');
  assert.equal(subClips.length, 2);
  assert.equal(subClips[0].text, '你好，世界。');
  assert.equal(tl.clips.filter((c) => c.trackId === 'track_voice_1').length, 2);
  assert.equal(tl.clips.filter((c) => c.trackId === 'track_bgm_1').length, 1);

  const edited = updateSubtitleClip(tl, subClips[0].id, { startSec: 0.5, durationSec: 2.5, text: '你好，ReelNode！' });
  assert.equal(edited.ok, true);
  tl = edited.timeline;

  const srt = generateSrtFromTimeline(tl);
  assert.ok(srt.includes('00:00:00,500 --> 00:00:03,000'));
  assert.ok(srt.includes('你好，ReelNode！'));
  assert.ok(srt.includes('我们出发吧！'));

  const directSubs = buildSubtitlesFromShots(spec.shots);
  assert.equal(directSubs.length, 2);
  const reimp = importSubtitlesIntoTimeline(tl, spec.shots, { mode: 'replace' });
  assert.equal(reimp.ok, true);
  assert.equal(reimp.importedCount, 2);
});

test('Q1 server: FFmpeg command build (soft & burn), progress/failure state & atomic persistence', () => {
  const dir = makeTmpDir();
  try {
    const tl = initTimelineFromEpisodeSpec({
      projectId: 'srv_demo',
      shots: [{ id: 's1', title: 'S1', durationSec: 4, dialogue: '测试字幕' }],
    });

    const saved = saveTimelineEditorState(dir, 'srv_demo', tl);
    assert.equal(saved.ok, true);
    const expectedFile = path.join(dir, 'timeline', 'srv_demo.json');
    assert.equal(fs.existsSync(expectedFile), true);

    const loaded = loadTimelineEditorState(dir, 'srv_demo');
    assert.equal(loaded.exists, true);
    assert.equal(loaded.timeline.clips.length, tl.clips.length);

    const softCmd = buildTimelineFfmpegCommand(tl, { dataDir: dir, subtitleMode: 'soft' });
    assert.equal(softCmd.ok, true);
    assert.equal(softCmd.subtitleMode, 'soft');
    assert.ok(softCmd.args.includes('mov_text'));

    const burnCmd = buildTimelineFfmpegCommand(tl, { dataDir: dir, subtitleMode: 'burn' });
    assert.equal(burnCmd.ok, true);
    assert.equal(burnCmd.subtitleMode, 'burn');
    assert.ok(burnCmd.command.includes('subtitles=filename='));

    const dryJob = startTimelineExportJob(dir, 'srv_demo', { subtitleMode: 'soft', execute: false });
    assert.equal(dryJob.ok, true);
    assert.equal(dryJob.job.status, 'completed');
    assert.equal(dryJob.job.progress, 100);
    assert.equal(fs.existsSync(dryJob.job.srtPath), true);
    assert.equal(getTimelineExportJob(dryJob.job.jobId).ok, true);

    const failJob = startTimelineExportJob(dir, 'srv_demo', { subtitleMode: 'soft', execute: true });
    assert.equal(failJob.ok, true);
    assert.equal(failJob.job.status, 'failed');
    assert.ok(failJob.job.error.includes('MISSING_VIDEO_INPUT'));
    assert.ok(failJob.job.retryHint);

    const impRes = importSubtitlesToTimelineState(dir, 'srv_demo', {
      shots: [{ id: 's9', durationSec: 3, dialogue: '新导入台词' }],
    });
    assert.equal(impRes.ok, true);
    assert.equal(impRes.importedCount, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

test('Q1 server: HTTP API endpoints roundtrip', async () => {
  const dir = makeTmpDir('rn-r47-http-');
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
    const onData = (buf) => {
      if (String(buf).includes(String(port)) || String(buf).toLowerCase().includes('listen')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early: ${code}`));
    });
  });

  const reqJson = (urlPath, method = 'GET', body = null) =>
    new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : null;
      const req = http.request(`${base}${urlPath}`, {
        method,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

  try {
    const g1 = await reqJson('/api/timeline/state?projectId=api_p1');
    assert.equal(g1.status, 200);
    assert.equal(g1.json.ok, true);
    assert.ok(g1.json.editorTimeline);

    const p1 = await reqJson('/api/timeline/state', 'POST', {
      projectId: 'api_p1',
      timeline: initTimelineFromEpisodeSpec({
        projectId: 'api_p1',
        shots: [{ id: 's1', durationSec: 4, dialogue: 'HTTP API 字幕测试' }],
      }),
    });
    assert.equal(p1.status, 200);
    assert.equal(p1.json.ok, true);

    const imp = await reqJson('/api/timeline/import-subtitles', 'POST', {
      projectId: 'api_p1',
      shots: [{ id: 's1', durationSec: 3, dialogue: '更新后的 HTTP 字幕' }],
    });
    assert.equal(imp.status, 200);
    assert.equal(imp.json.importedCount, 1);

    const exp = await reqJson('/api/timeline/export', 'POST', {
      projectId: 'api_p1',
      subtitleMode: 'burn',
      execute: false,
    });
    assert.equal(exp.status, 200);
    assert.equal(exp.json.job.status, 'completed');
    assert.equal(exp.json.job.subtitleMode, 'burn');

    const jobPoll = await reqJson(`/api/timeline/export/${exp.json.job.jobId}`);
    assert.equal(jobPoll.status, 200);
    assert.equal(jobPoll.json.job.jobId, exp.json.job.jobId);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Q1 static contract: HTML wiring, MIT attribution & offline fallback', () => {
  const html = fs.readFileSync('reelnode-mvp.html', 'utf8');
  assert.ok(html.includes('id="btnTimelineEditor"'));
  assert.ok(html.includes('id="timelineEditorModal"'));
  assert.ok(html.includes('./canvas/mvp-timeline-editor.css'));
  assert.ok(html.includes('./canvas/mvp-timeline-editor.js'));

  const core = fs.readFileSync('src/core/timelineEditor.js', 'utf8');
  assert.ok(core.includes('OpenReel Video'));
  assert.ok(core.includes('MIT License'));

  const ui = fs.readFileSync('canvas/mvp-timeline-editor.js', 'utf8');
  assert.ok(ui.includes('localStorage'));
  assert.ok(ui.includes('tlBtnImportSubs'));
  assert.ok(ui.includes('tlBtnExport'));
});
