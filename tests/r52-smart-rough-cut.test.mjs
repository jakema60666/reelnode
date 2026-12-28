import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  parseFfmpegSilenceDetect,
  detectSilenceFromRmsFrames,
  computeRoughCutRanges,
  estimateDialogueDurationSec,
  alignShotsToDialogue,
  buildAlignedSubtitleClips,
  buildAutoBgmClip,
  planSmartRoughCut,
  applyRoughCutToTimeline,
  restoreTimelineSnapshot,
} from '../src/core/smartRoughCut.js';
import {
  createEmptyTimeline,
  generateSrtFromTimeline,
  initTimelineFromEpisodeSpec,
} from '../src/core/timelineEditor.js';
import {
  detectSilenceForMedia,
  planRoughCutForProject,
  applyRoughCutForProject,
} from '../server/smartRoughCutService.mjs';
import {
  buildTimelineFfmpegCommand,
  startTimelineExportJob,
} from '../server/timelineExport.mjs';

function makeTempDir(prefix = 'rn-r52-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('r52.1 silence detection: FFmpeg stderr parser, RMS frames, padding & minKeepSpeechSec', () => {
  const sampleStderr = [
    '[silencedetect @ 0x1] silence_start: 0',
    '[silencedetect @ 0x1] silence_end: 0.85 | silence_duration: 0.85',
    '[silencedetect @ 0x1] silence_start: 2.10',
    '[silencedetect @ 0x1] silence_end: 3.10 | silence_duration: 1.00',
    '[silencedetect @ 0x1] silence_start: 5.20',
  ].join('\n');

  const parsed = parseFfmpegSilenceDetect(sampleStderr, 6.0);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].startSec, 0);
  assert.equal(parsed[0].endSec, 0.85);
  assert.equal(parsed[2].startSec, 5.2);
  assert.equal(parsed[2].endSec, 6.0);

  // Pure RMS frame array detection (0.1s per frame)
  const frames = [
    0.005, 0.005, 0.005, 0.005, 0.005, // 0.0..0.5s silence (-46dB)
    0.2, 0.25, 0.22, 0.18, 0.21,       // 0.5..1.0s speech
    0.002, 0.002, 0.002, 0.002, 0.002, 0.002, // 1.0..1.6s silence
    0.3,                               // 1.6..1.7s tiny blip (filtered by minKeepSpeechSec=0.25)
    0.002, 0.002, 0.002, 0.002, 0.002, // 1.7..2.2s silence
    0.24, 0.26, 0.22, 0.19,            // 2.2..2.6s speech
  ];
  const rmsSilences = detectSilenceFromRmsFrames(frames, {
    frameDurationSec: 0.1,
    silenceThresholdDb: -32,
    minSilenceSec: 0.45,
  });
  assert.ok(rmsSilences.length >= 2);

  // Threshold sensitivity: stricter -50dB threshold detects fewer silences than -32dB
  const strictSilences = detectSilenceFromRmsFrames(frames, {
    frameDurationSec: 0.1,
    silenceThresholdDb: -50,
    minSilenceSec: 0.45,
  });
  assert.ok(strictSilences.length < rmsSilences.length);

  // Breath padding protects leading/trailing speech edges
  const rangeRes = computeRoughCutRanges({
    durationSec: 6.0,
    silenceIntervals: parsed,
    minSilenceSec: 0.45,
    minKeepSpeechSec: 0.25,
    paddingMs: 100,
  });
  assert.equal(rangeRes.ok, true);
  assert.ok(rangeRes.savedSec > 1.5);
  assert.equal(rangeRes.keepRanges[0].sourceInSec, 0.75); // 0.85 - 0.10 padding
  assert.equal(rangeRes.keepRanges[0].sourceOutSec, 2.2); // 2.10 + 0.10 padding
});

test('r52.2 dialogue-aligned shot trimming: timestamps, estimated fallback, overlap resolution & ripple', () => {
  const est = estimateDialogueDurationSec('你终于来了，我等了整整一夜。', { charsPerSec: 4.0, dialogueBufferSec: 0.25 });
  assert.equal(est.timingSource, 'estimated');
  assert.equal(est.cjkChars, 12);
  assert.equal(est.durationSec, 3.25); // 12 / 4.0 + 0.25

  const aligned = alignShotsToDialogue([
    {
      id: 's1',
      title: '镜头1',
      durationSec: 6,
      sourceMaxDurationSec: 6,
      lines: [
        { id: 'l1', text: '第一句', startSec: 0.5, endSec: 2.2 },
        { id: 'l2', text: '重叠的第二句', startSec: 1.8, endSec: 3.4 }, // overlaps by 0.4s
      ],
    },
    {
      id: 's2',
      title: '镜头2',
      durationSec: 5,
      sourceMaxDurationSec: 5,
      dialogue: '没有时间戳的估算台词。',
    },
  ], { paddingMs: 80, charsPerSec: 4.0, dialogueBufferSec: 0.25 });

  assert.equal(aligned.timingSummary.timestampCount, 2);
  assert.equal(aligned.timingSummary.estimatedCount, 1);
  assert.ok(aligned.conflictsResolved.some((c) => c.type === 'line_overlap_shifted'));

  // Shots must be ripple-packed with zero inter-shot overlap
  assert.equal(aligned.alignedShots[0].startSec, 0);
  assert.equal(aligned.alignedShots[1].startSec, aligned.alignedShots[0].endSec);

  // Estimated line is explicitly marked
  const estLine = aligned.alignedLines.find((l) => l.shotId === 's2');
  assert.equal(estLine.timingSource, 'estimated');
  assert.ok(estLine.startSec >= aligned.alignedShots[1].startSec);
});

test('r52.3 subtitle & BGM auto-track placement + SRT consistency + undo/restore conservation', () => {
  const baseShots = [
    {
      id: 'sh1',
      title: '开场',
      durationSec: 6,
      dialogue: '雨夜里没有退路。',
      dialogueStartSec: 0.8,
      dialogueEndSec: 3.2,
    },
    {
      id: 'sh2',
      title: '转折',
      durationSec: 5,
      dialogue: '合同已经签好了。',
      dialogueStartSec: 0.5,
      dialogueEndSec: 2.8,
    },
  ];
  const baseTimeline = initTimelineFromEpisodeSpec({ projectId: 'r52_demo', shots: baseShots });
  const originalClipsJson = JSON.stringify(baseTimeline.clips);

  const plan = planSmartRoughCut({
    shots: baseShots,
    bgmPath: '/tmp/short_bgm.mp3',
    bgmDurationSec: 3.0, // shorter than rough-cut total -> must loop
    params: { paddingMs: 80, bgmMode: 'auto', fadeInSec: 0.5, fadeOutSec: 0.7, bgmVolume: 0.25, duckingEnabled: true, loudnormEnabled: true },
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.bgmClip.roughCutBgm.fitAction, 'loop');
  assert.ok(plan.bgmClip.roughCutBgm.loopCount >= 2);
  assert.ok(plan.bgmClip.roughCutBgm.duckingWindows.length >= 1);

  const applied = applyRoughCutToTimeline(baseTimeline, plan);
  assert.equal(applied.ok, true);

  // Subtitles match aligned lines & SRT matches generated S1 track
  const subClips = applied.timeline.clips.filter((c) => c.trackId === 'track_sub_1');
  assert.equal(subClips.length, plan.alignedLines.length);
  for (let i = 0; i < subClips.length; i += 1) {
    assert.equal(subClips[i].startSec, plan.alignedLines[i].startSec);
    assert.equal(subClips[i].durationSec, plan.alignedLines[i].durationSec);
  }
  const srt = generateSrtFromTimeline(applied.timeline);
  assert.ok(srt.includes('雨夜里没有退路。'));
  assert.ok(srt.includes('合同已经签好了。'));

  // Undo restores exact original clip set
  const restored = restoreTimelineSnapshot(applied.timeline);
  assert.equal(restored.ok, true);
  assert.equal(JSON.stringify(restored.timeline.clips), originalClipsJson);
});

test('r52.4 BGM trim mode when source is longer than timeline', () => {
  const bgm = buildAutoBgmClip({
    totalDurationSec: 6.5,
    bgmDurationSec: 20.0,
    bgmMode: 'auto',
    fadeInSec: 0.8,
    fadeOutSec: 1.0,
    bgmVolume: 0.3,
  });
  assert.equal(bgm.roughCutBgm.fitAction, 'trim');
  assert.equal(bgm.durationSec, 6.5);
  assert.equal(bgm.roughCutBgm.fadeInSec, 0.8);
  assert.equal(bgm.roughCutBgm.fadeOutSec, 1.0);
});

test('r52.5 FFmpeg command builder includes trim/atrim/setpts, BGM loop/fade, ducking, loudnorm & soft/burn subtitles', () => {
  const tmpDir = makeTempDir();
  try {
    const plan = planSmartRoughCut({
      shots: [
        { id: 'v1', title: 'S1', durationSec: 5, videoPath: '/media/v1.mp4', dialogue: '你好世界', dialogueStartSec: 0.6, dialogueEndSec: 2.6 },
        { id: 'v2', title: 'S2', durationSec: 4, videoPath: '/media/v2.mp4', dialogue: '再见', dialogueStartSec: 0.3, dialogueEndSec: 1.9 },
      ],
      bgmPath: '/media/bgm.mp3',
      bgmDurationSec: 2.0,
      params: { bgmMode: 'auto', fadeInSec: 0.4, fadeOutSec: 0.5, bgmVolume: 0.25, duckingEnabled: true, loudnormEnabled: true },
    });
    const applied = applyRoughCutToTimeline(createEmptyTimeline({ projectId: 'r52_cmd' }), plan);

    const soft = buildTimelineFfmpegCommand(applied.timeline, {
      dataDir: tmpDir,
      subtitleMode: 'soft',
      includeClipAudio: true,
    });
    assert.equal(soft.ok, true);
    assert.ok(soft.command.includes('trim=start='));
    assert.ok(soft.command.includes('setpts=PTS-STARTPTS'));
    assert.ok(soft.command.includes('atrim=start='));
    assert.ok(soft.command.includes('-stream_loop -1'));
    assert.ok(soft.command.includes('afade=t=in:'));
    assert.ok(soft.command.includes('afade=t=out:'));
    assert.ok(soft.command.includes("enable='between(t,"));
    assert.ok(soft.command.includes('loudnorm=I='));
    assert.ok(soft.command.includes('mov_text'));

    const burn = buildTimelineFfmpegCommand(applied.timeline, {
      dataDir: tmpDir,
      subtitleMode: 'burn',
      includeClipAudio: true,
      roughCut: { duckingMode: 'sidechain', duckingEnabled: true, loudnormEnabled: true },
    });
    assert.equal(burn.ok, true);
    assert.ok(burn.command.includes('sidechaincompress='));
    assert.ok(burn.command.includes('subtitles=filename='));

    // Invalid subtitleMode & bgmVolume must fail loudly
    const badMode = buildTimelineFfmpegCommand(applied.timeline, { dataDir: tmpDir, subtitleMode: 'invalid' });
    assert.equal(badMode.ok, false);
    assert.equal(badMode.error, 'INVALID_SUBTITLE_MODE');

    const badVol = buildTimelineFfmpegCommand(applied.timeline, { dataDir: tmpDir, bgmVolume: 9 });
    assert.equal(badVol.ok, false);
    assert.equal(badVol.error, 'INVALID_BGM_VOLUME');

    // Missing media file with execute=true must fail explicitly (never silent success)
    const failJob = startTimelineExportJob(tmpDir, 'r52_cmd', {
      timeline: applied.timeline,
      execute: true,
    });
    assert.equal(failJob.job.status, 'failed');
    assert.ok(failJob.job.error.startsWith('MISSING_VIDEO_INPUT'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r52.6 server service atomic apply/undo persistence in isolated DATA_DIR', () => {
  const tmpDir = makeTempDir();
  try {
    const plan = planRoughCutForProject(tmpDir, 'proj_r52', {
      shots: [
        { id: 's1', title: 'S1', durationSec: 5, dialogue: '测试一句台词。', dialogueStartSec: 0.5, dialogueEndSec: 2.5 },
      ],
      params: { paddingMs: 100 },
    });
    assert.equal(plan.ok, true);

    const applied = applyRoughCutForProject(tmpDir, 'proj_r52', { plan });
    assert.equal(applied.ok, true);
    assert.equal(applied.hasUndoSnapshot, true);
    assert.ok(applied.srtContent.includes('测试一句台词。'));

    const undone = applyRoughCutForProject(tmpDir, 'proj_r52', { action: 'undo' });
    assert.equal(undone.ok, true);
    assert.equal(undone.action, 'undo');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r52.7 real FFmpeg silencedetect e2e + missing file error handling', async (t) => {
  const missing = await detectSilenceForMedia({ filePath: '/nonexistent/path/audio_r52.wav' });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 404);
  assert.ok(missing.error.includes('MEDIA_FILE_NOT_FOUND'));

  const badParam = await detectSilenceForMedia({ silenceThresholdDb: 5, rmsFrames: [0.1, 0.2] });
  assert.equal(badParam.ok, false);
  assert.equal(badParam.error, 'INVALID_SILENCE_THRESHOLD_DB');

  if (!hasFfmpeg()) {
    t.skip('ffmpeg not installed');
    return;
  }

  const tmpDir = makeTempDir();
  try {
    const wavPath = path.join(tmpDir, 'synthetic_silence.wav');
    // 1.0s silence -> 1.0s 440Hz tone -> 1.0s silence
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=1.0',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=1.0',
      '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=1.0',
      '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]',
      '-map', '[a]', '-y', wavPath,
    ]);

    const res = await detectSilenceForMedia({
      filePath: wavPath,
      silenceThresholdDb: -32,
      minSilenceSec: 0.45,
      paddingMs: 80,
    });
    assert.equal(res.ok, true);
    assert.equal(res.detectionMode, 'ffmpeg_silencedetect');
    assert.ok(res.detectedSilences.length >= 2, `expected >=2 silences, got ${JSON.stringify(res.detectedSilences)}`);
    assert.ok(res.savedSec > 1.0, `expected >1s saved, got ${res.savedSec}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r52.8 scope guard: no fancy-caption / SFX / B-Roll placeholders in smart rough cut files', () => {
  const files = [
    'src/core/smartRoughCut.js',
    'server/smartRoughCutService.mjs',
    'canvas/mvp-smart-rough-cut.js',
    'canvas/mvp-smart-rough-cut.css',
  ];
  for (const rel of files) {
    const text = fs.readFileSync(path.resolve(rel), 'utf-8');
    // Ignore the header comment line stating explicit out-of-scope
    const body = text.split('\n').filter((l) => !l.includes('Explicitly out of scope')).join('\n');
    assert.ok(!/花字/.test(body), `${rel} should not contain 花字 UI/code`);
    assert.ok(!/B-Roll/i.test(body), `${rel} should not contain B-Roll UI/code`);
    assert.ok(!/音效铺轨|autoSfx|sfxGenerator/i.test(body), `${rel} should not contain SFX generator UI/code`);
  }
});
