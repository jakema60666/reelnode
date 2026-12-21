/**
 * 故事 / 剧本 → 3:4 竖屏 AI 漫剧/视频画布导入器
 * 默认使用网页订阅桥接模式（nano-banana-3-web + omni-flow-web，零 API 费用）
 */

const TAG_RE = /@([A-Za-z0-9_\u4e00-\u9fa5]+)/g;
const SHOT_PREFIX_RE = /^(?:镜头\s*\d+|shot\s*\d+|scene\s*\d+|第\s*\d+\s*幕|\d+\s*[.)、:：])\s*[:：]?\s*/i;
const DIALOGUE_RE = /(?:台词|对白|旁白|dialogue|line)\s*[:：]\s*["“”]?([^"“”\n]+)["“”]?/i;
const DURATION_RE = /(\d+(?:\.\d+)?)\s*(?:s|sec|秒)/i;

function extractTags(text) {
  const found = new Set();
  let m;
  while ((m = TAG_RE.exec(text)) !== null) {
    found.add(`@${m[1]}`);
  }
  return Array.from(found);
}

export function parseStoryToShots(rawText = '', options = {}) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  const defaultDuration = Math.max(2, Math.min(10, Number(options.defaultDuration || 4)));
  const rawLines = text
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const shots = [];
  rawLines.forEach((line, idx) => {
    const cleanLine = line.replace(SHOT_PREFIX_RE, '').trim();
    const parts = cleanLine.split(/[｜|]/).map((s) => s.trim()).filter(Boolean);
    const visualRaw = parts[0] || cleanLine;

    let dialogue = '';
    for (const part of parts.slice(1)) {
      const dm = DIALOGUE_RE.exec(part);
      if (dm) dialogue = dm[1].trim();
      else if (!DURATION_RE.test(part) && !dialogue) dialogue = part.replace(/^["“]|["”]$/g, '').trim();
    }
    if (!dialogue) {
      const dm = DIALOGUE_RE.exec(cleanLine);
      if (dm) dialogue = dm[1].trim();
    }

    const durMatch = DURATION_RE.exec(cleanLine);
    const duration = durMatch ? Math.max(2, Math.min(10, Number(durMatch[1]))) : defaultDuration;
    const tags = extractTags(visualRaw);

    const visual = visualRaw.replace(DIALOGUE_RE, '').trim();
    shots.push({
      id: idx + 1,
      size: idx === 0 ? 'LS' : (idx % 3 === 1 ? 'MCU' : 'CU'),
      move: idx % 2 === 0 ? 'push' : 'tracking',
      duration,
      imagePrompt: visual,
      videoPrompt: `${visual}，镜头${idx % 2 === 0 ? '缓慢推近' : '自然跟拍'}`,
      dialogue,
      tags,
    });
  });

  return shots;
}

function fmtSrtTime(sec) {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(totalMs / 3600000);
  const m = Math.floor((totalMs % 3600000) / 60000);
  const s = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function buildSrtFromShots(shots = []) {
  let cursor = 0;
  const blocks = [];
  let idx = 1;
  for (const shot of shots) {
    const dur = Math.max(1, Number(shot.duration) || 4);
    const text = String(shot.dialogue || '').trim();
    if (text) {
      blocks.push(`${idx}\n${fmtSrtTime(cursor)} --> ${fmtSrtTime(cursor + dur)}\n${text}`);
      idx += 1;
    }
    cursor += dur;
  }
  return blocks.join('\n\n');
}

export function buildGraphFromStory(rawText, options = {}) {
  const ratio = String(options.ratio || '3:4');
  const projectId = String(options.projectId || 'story_project');
  const shots = parseStoryToShots(rawText, options);
  const srt = buildSrtFromShots(shots);

  const nodes = [
    {
      id: 'n_story_script',
      type: 'script',
      x: 60,
      y: 120,
      title: options.title || `${ratio} 竖屏漫剧分镜表`,
      data: { ratio, shots },
    },
  ];
  const edges = [];
  const allTags = Array.from(new Set(shots.flatMap((s) => s.tags || [])));

  shots.forEach((shot, i) => {
    const y = 60 + i * 260;
    const imgId = `n_img_${shot.id}`;
    const vidId = `n_vid_${shot.id}`;
    nodes.push({
      id: imgId,
      type: 'image',
      x: 420,
      y,
      title: `镜${shot.id} 主图 (${ratio})`,
      data: {
        mode: 'WEB_BRIDGE',
        provider: 'nano-banana-3-web',
        ratio,
        lens: shot.size === 'CU' ? '85mm' : shot.size === 'MCU' ? '50mm' : '24mm',
        prompt: shot.imagePrompt,
        tags: shot.tags,
        takes: [],
      },
    });
    nodes.push({
      id: vidId,
      type: 'video',
      x: 740,
      y,
      title: `镜${shot.id} 动态 (${shot.duration}s)`,
      data: {
        mode: 'WEB_BRIDGE',
        provider: 'omni-flow-web',
        cameraMove: shot.move,
        duration: Math.max(8, shot.duration),
        nativeAudioSync: true,
        prompt: shot.videoPrompt,
        takes: [],
      },
    });
    edges.push({ id: `e_s_${imgId}`, from: 'n_story_script', to: imgId });
    edges.push({ id: `e_${imgId}_${vidId}`, from: imgId, to: vidId });
    edges.push({ id: `e_${vidId}_comp`, from: vidId, to: 'n_story_compose' });
  });

  if (srt) {
    nodes.push({
      id: 'n_story_tts',
      type: 'audio',
      x: 740,
      y: 80 + shots.length * 260,
      title: '分镜对白配音 (TTS)',
      data: { mode: 'tts', voice: 'Kore', text: shots.map((s) => s.dialogue).filter(Boolean).join('\n') },
    });
    edges.push({ id: 'e_tts_comp', from: 'n_story_tts', to: 'n_story_compose' });
  }

  nodes.push({
    id: 'n_story_compose',
    type: 'compose',
    x: 1080,
    y: 160,
    title: `${ratio} 成片合成与字幕`,
    data: { ratio, srt, clips: [] },
  });

  return {
    ok: true,
    projectId,
    defaultMode: 'WEB_BRIDGE',
    ratio,
    shotCount: shots.length,
    tags: allTags,
    srt,
    nodes,
    edges,
  };
}
