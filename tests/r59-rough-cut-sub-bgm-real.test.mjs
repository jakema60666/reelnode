import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  BGM_PRESETS,
  DEFAULT_ROUGH_CUT_PARAMS,
  getBgmPresetById,
  resolveBgmPresetFromRef,
  getActiveSubtitleAtTime,
  getBgmGainAtTime,
  planSmartRoughCut,
  applyRoughCutToTimeline,
} from '../src/core/smartRoughCut.js';
import {
  createEmptyTimeline,
  generateSrtFromTimeline,
} from '../src/core/timelineEditor.js';
import {
  listBgmPresets,
  synthesizeBgmPresetWav,
} from '../server/smartRoughCutService.mjs';
import {
  buildTimelineFfmpegCommand,
  startTimelineExportJob,
  getTimelineExportJob,
} from '../server/timelineExport.mjs';

function makeTempDir(prefix = 'rn-r59-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function hasFfmpegAndFfprobe() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function waitForExportJob(jobId, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = getTimelineExportJob(jobId);
    if (res.ok && res.job && (res.job.status === 'completed' || res.job.status === 'failed')) {
      return res.job;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Export job timed out: ${jobId}`);
}

test('r59.1 rough cut generates real S1 subtitles & A2 BGM preset (sorted, bounded, non-negative)', () => {
  assert.ok(DEFAULT_ROUGH_CUT_PARAMS.bgmVolume >= 0.18 && DEFAULT_ROUGH_CUT_PARAMS.bgmVolume <= 0.25,
    `default BGM volume should be 18%-25%, got ${DEFAULT_ROUGH_CUT_PARAMS.bgmVolume}`);
  assert.ok(BGM_PRESETS.length >= 3, 'should expose at least 3 built-in BGM presets');
  assert.equal(listBgmPresets().length, BGM_PRESETS.length);

  const plan = planSmartRoughCut({
    shots: [
      { id: 'sh1', title: '镜头1', durationSec: 5.0, dialogue: '雨夜里没有退路。', dialogueStartSec: 0.6, dialogueEndSec: 2.8 },
      { id: 'sh2', title: '镜头2', durationSec: 4.5, dialogue: '合同已经签好了。', dialogueStartSec: 0.4, dialogueEndSec: 2.5 },
      { id: 'sh3', title: '镜头3', durationSec: 4.0, dialogue: '天亮前给我答案。', dialogueStartSec: 0.5, dialogueEndSec: 2.6 },
    ],
    bgmPreset: 'warm_narrative',
    params: { paddingMs: 80, bgmMode: 'auto', fadeInSec: 0.5, fadeOutSec: 0.6, duckingEnabled: true },
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.subtitleClips.length, 3);
  assert.ok(plan.bgmClip);
  assert.equal(plan.bgmClip.sourceRef, 'bgm:preset:warm_narrative');
  assert.equal(plan.bgmClip.roughCutBgm.bgmPreset, 'warm_narrative');
  assert.equal(plan.bgmClip.roughCutBgm.bgmSourceType, 'preset');
  assert.ok(plan.bgmClip.roughCutBgm.volume >= 0.18 && plan.bgmClip.roughCutBgm.volume <= 0.25);

  const totalDur = plan.afterSummary.durationSec;
  let prevStart = -1;
  for (const sub of plan.subtitleClips) {
    assert.ok(sub.startSec >= 0, `subtitle startSec must be >= 0, got ${sub.startSec}`);
    assert.ok(sub.durationSec > 0, `subtitle durationSec must be > 0, got ${sub.durationSec}`);
    assert.ok(sub.startSec >= prevStart, 'subtitles must be sorted ascending');
    assert.ok(sub.startSec + sub.durationSec <= totalDur + 0.002,
      `subtitle end ${sub.startSec + sub.durationSec} exceeds timeline duration ${totalDur}`);
    prevStart = sub.startSec;
  }

  const applied = applyRoughCutToTimeline(createEmptyTimeline({ projectId: 'r59_sub' }), plan);
  assert.equal(applied.ok, true);
  const srt = generateSrtFromTimeline(applied.timeline);
  assert.ok(srt.includes('雨夜里没有退路。'));
  assert.ok(srt.includes('合同已经签好了。'));
  assert.ok(srt.includes('天亮前给我答案。'));

  // Active subtitle lookup at hit, miss, and muted states
  const firstSub = plan.subtitleClips[0];
  const hit = getActiveSubtitleAtTime(applied.timeline, firstSub.startSec + 0.2);
  assert.ok(hit);
  assert.equal(hit.text, '雨夜里没有退路。');

  const miss = getActiveSubtitleAtTime(applied.timeline, totalDur + 2.0);
  assert.equal(miss, null);

  const mutedTl = JSON.parse(JSON.stringify(applied.timeline));
  mutedTl.tracks.find((t) => t.type === 'subtitle').muted = true;
  assert.equal(getActiveSubtitleAtTime(mutedTl, firstSub.startSec + 0.2), null);
});

test('r59.2 BGM preset resolution, switching & ducking gain attenuation math', () => {
  assert.equal(getBgmPresetById('light_suspense')?.label, '轻悬疑脉冲');
  assert.equal(getBgmPresetById('warm_narrative')?.label, '暖调叙事');
  assert.equal(getBgmPresetById('tense_drive')?.label, '紧张推进');
  assert.equal(resolveBgmPresetFromRef('bgm:preset:tense_drive')?.id, 'tense_drive');
  assert.equal(resolveBgmPresetFromRef('bgm:unknown_dead_placeholder'), null);

  const bgmClip = {
    durationSec: 10,
    roughCutBgm: {
      volume: 0.22,
      fadeInSec: 1.0,
      fadeOutSec: 1.0,
      duckingEnabled: true,
      duckingDb: -10,
      duckingLinear: 0.316,
      duckingWindows: [{ startSec: 2.0, endSec: 5.0 }],
    },
  };

  // Fade-in start (t=0) -> 0
  const atStart = getBgmGainAtTime(bgmClip, 0);
  assert.equal(atStart.effectiveGain, 0);

  // Non-speech steady section (t=6.5) -> full base volume 0.22
  const normal = getBgmGainAtTime(bgmClip, 6.5);
  assert.equal(normal.isDucked, false);
  assert.equal(normal.effectiveGain, 0.22);

  // Speech active window (t=3.0) -> attenuated by duckingLinear
  const ducked = getBgmGainAtTime(bgmClip, 3.0);
  assert.equal(ducked.isDucked, true);
  assert.equal(ducked.dialogueGain, 1);
  assert.ok(ducked.effectiveGain < normal.effectiveGain * 0.4,
    `expected ducked gain ${ducked.effectiveGain} well below normal ${normal.effectiveGain}`);
});

test('r59.3 missing BGM file or bogus placeholder ref fails loudly (never silently drops BGM)', () => {
  const tmpDir = makeTempDir();
  try {
    const vidPath = path.join(tmpDir, 'v1.mp4');
    fs.writeFileSync(vidPath, 'fake'); // only needs to exist for pre-spawn BGM check

    const plan = planSmartRoughCut({
      shots: [{ id: 'v1', title: 'S1', durationSec: 3, videoPath: vidPath, dialogue: '你好', dialogueStartSec: 0.2, dialogueEndSec: 1.8 }],
      bgmPath: path.join(tmpDir, 'does_not_exist_bgm.wav'),
    });
    const applied = applyRoughCutToTimeline(createEmptyTimeline({ projectId: 'r59_miss' }), plan);

    const jobMissing = startTimelineExportJob(tmpDir, 'r59_miss', {
      timeline: applied.timeline,
      execute: true,
    });
    assert.equal(jobMissing.job.status, 'failed');
    assert.ok(jobMissing.job.error.startsWith('MISSING_BGM_INPUT'),
      `expected MISSING_BGM_INPUT, got ${jobMissing.job.error}`);

    // Dead placeholder bgm:nonexistent_placeholder without valid preset must also fail loudly
    const deadTl = JSON.parse(JSON.stringify(applied.timeline));
    const bgmClip = deadTl.clips.find((c) => c.trackId === 'track_bgm_1');
    bgmClip.sourceRef = 'bgm:nonexistent_placeholder';
    delete bgmClip.roughCutBgm.bgmPreset;

    const jobDead = startTimelineExportJob(tmpDir, 'r59_miss_dead', {
      timeline: deadTl,
      execute: true,
    });
    assert.equal(jobDead.job.status, 'failed');
    assert.ok(jobDead.job.error.startsWith('MISSING_BGM_INPUT'),
      `expected MISSING_BGM_INPUT for dead ref, got ${jobDead.job.error}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('r59.4 real FFmpeg end-to-end export with video + dialogue audio + synthesized BGM + soft subtitles (ffprobe verified)', async (t) => {
  if (!hasFfmpegAndFfprobe()) {
    t.skip('ffmpeg/ffprobe not installed');
    return;
  }

  const tmpDir = makeTempDir('rn-r59-e2e-');
  try {
    // 1. Synthesize a 3s test video with embedded dialogue-like audio tone
    const vid1 = path.join(tmpDir, 'shot_1.mp4');
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=360x640:r=24:d=3',
      '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=44100:duration=3',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '96k', '-ac', '2',
      '-shortest', '-y', vid1,
    ]);

    // 2. Verify standalone FFmpeg lavfi preset BGM WAV synthesis
    const wavOut = path.join(tmpDir, 'test_bgm_light_suspense.wav');
    const synth = await synthesizeBgmPresetWav({
      presetId: 'light_suspense',
      durationSec: 2.5,
      outputPath: wavOut,
    });
    assert.equal(synth.ok, true, synth.error);
    assert.ok(fs.existsSync(wavOut) && fs.statSync(wavOut).size > 1000);

    // 3. Plan & apply rough cut with built-in preset BGM + S1 subtitle
    const plan = planSmartRoughCut({
      shots: [
        {
          id: 'shot_1',
          title: '镜头 1 · 实测',
          durationSec: 3.0,
          sourceMaxDurationSec: 3.0,
          videoPath: vid1,
          speaker: '林晚',
          dialogue: '实测字幕与背景音乐导出。',
          dialogueStartSec: 0.3,
          dialogueEndSec: 2.5,
        },
      ],
      bgmPreset: 'light_suspense',
      params: {
        paddingMs: 80,
        bgmMode: 'auto',
        fadeInSec: 0.3,
        fadeOutSec: 0.4,
        bgmVolume: 0.22,
        duckingEnabled: true,
        loudnormEnabled: true,
      },
    });
    assert.equal(plan.ok, true);
    const applied = applyRoughCutToTimeline(createEmptyTimeline({ projectId: 'r59_e2e' }), plan);

    // Ensure command preview includes BGM + ducking + subtitles
    const cmdCheck = buildTimelineFfmpegCommand(applied.timeline, {
      dataDir: tmpDir,
      subtitleMode: 'soft',
      includeClipAudio: true,
    });
    assert.equal(cmdCheck.ok, true);
    assert.ok(cmdCheck.command.includes('bgm_preset_light_suspense.wav'));
    assert.ok(cmdCheck.command.includes('mov_text'));

    // 4. Execute REAL FFmpeg mux (will auto-synthesize bgm_preset_light_suspense.wav inside export dir)
    const started = startTimelineExportJob(tmpDir, 'r59_e2e', {
      timeline: applied.timeline,
      subtitleMode: 'soft',
      includeClipAudio: true,
      execute: true,
    });
    assert.equal(started.ok, true);

    const done = await waitForExportJob(started.job.jobId, 45000);
    assert.equal(done.status, 'completed', `FFmpeg export failed: ${done.error}`);
    assert.ok(fs.existsSync(done.outputPath), 'output MP4 missing');
    assert.ok(done.srtPath && fs.existsSync(done.srtPath), 'output SRT missing');

    // 5. Inspect final MP4 with ffprobe JSON
    const probeRaw = execFileSync('ffprobe', [
      '-v', 'error',
      '-print_format', 'json',
      '-show_streams',
      '-show_format',
      done.outputPath,
    ], { encoding: 'utf-8' });
    const probe = JSON.parse(probeRaw);
    const streamTypes = (probe.streams || []).map((s) => s.codec_type);
    const durationSec = Number(probe.format?.duration || 0);

    console.log('FFPROBE_SUMMARY:', JSON.stringify({
      streams: (probe.streams || []).map((s) => ({ codec_type: s.codec_type, codec_name: s.codec_name })),
      durationSec,
      sizeBytes: Number(probe.format?.size || 0),
    }));

    assert.ok(streamTypes.includes('video'), `missing video stream in ${streamTypes.join(',')}`);
    assert.ok(streamTypes.includes('audio'), `missing audio stream in ${streamTypes.join(',')}`);
    assert.ok(streamTypes.includes('subtitle'), `missing subtitle stream in ${streamTypes.join(',')}`);
    assert.ok(durationSec > 1.0, `expected non-zero valid duration, got ${durationSec}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
