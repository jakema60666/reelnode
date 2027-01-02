import {
  FLOW_CLIP_SEC,
  CHINESE_CHARS_PER_SEC_MAX,
  getSegmentCapSec,
  estimateDialogueDuration,
} from './segmentRules.js';
import {
  bindReferenceSlots,
  resolveTailFrameAvailability,
} from './tailFrameRelay.js';
import { normalizeVoiceIdentity } from './voicePipeline.js';
import { evaluateCausalGate } from './causalGate.js';
import { resolveGenreQcProfile, buildGenreQcRubric } from './genreQcProfiles.js';
import { scanPronunciationRisks } from './pronunciationScan.js';
import { auditBlindStory } from './blindStoryStrip.js';

// 生成前硬门禁：因果图谱（节拍/单集容量/伏笔断链）+题材质检+多音字预扫+盲审剥离。
// 显式带因果/节拍数据时因果错误硬拦；旧订单无该数据只警告不误杀。只警告不自动批准。
export function checkPreGenerationGate(pkg = {}) {
  const segments = Array.isArray(pkg?.segments) ? pkg.segments : [];
  const shots = Array.isArray(pkg?.shots) && pkg.shots.length
    ? pkg.shots
    : segments.flatMap((s) => (Array.isArray(s?.shots) ? s.shots : []));
  const explicit = pkg?.causalGate === true || Boolean(pkg?.beatSheet || pkg?.storyPackage)
    || shots.some((s) => s?.causal || s?.foreshadows || s?.paysOff || s?.phase || s?.beatPhase);
  const causal = shots.length
    ? evaluateCausalGate(
      { shots, beatSheet: pkg?.beatSheet, format: pkg?.format, projectConfig: pkg?.causalConfig },
      explicit ? {} : { requireBeatSheet: false },
    )
    : null;
  const errors = explicit && causal ? causal.errors.map((e) => `[${e.code}] ${e.message}`) : [];
  const lines = shots.map((s) => ({ id: s?.id, text: dialogueTextOf(s) })).filter((l) => l.text);
  const pronunciation = scanPronunciationRisks(lines);
  const pronFindings = pronunciation.findings || pronunciation.risks || [];
  const text = lines.map((l) => l.text).join(' ');
  const genre = resolveGenreQcProfile({ genre: pkg?.genre, text });
  const blind = shots.length ? auditBlindStory({ shots, title: pkg?.title, genre: pkg?.genre }) : null;
  const warnings = [
    ...(causal ? causal.warnings.map((w) => `[${w.code}] ${w.message}`) : []),
    ...(!explicit && causal ? causal.errors
      .filter((e) => /FORESHADOW|ORPHAN|PROP|KNOWLEDGE/.test(e.code))
      .map((e) => `[${e.code}] ${e.message}`) : []),
    ...pronFindings.filter((f) => f.severity === 'high').map((f) => `多音字风险 ${f.lineId || ''} ${f.reason || f.word}`),
  ];
  return {
    ok: errors.length === 0,
    code: errors.length ? 'CAUSAL_GATE_BLOCKED' : null,
    errors, warnings, explicit,
    causal: causal ? { ok: causal.ok, metrics: causal.metrics, phases: causal.phases } : null,
    genreProfile: genre?.profile?.id || genre?.id || null,
    genreRubric: genre ? buildGenreQcRubric(genre) : null,
    pronunciation: pronFindings,
    blind: blind ? { ok: blind.ok, issues: blind.issues || blind.findings || [] } : null,
  };
}

export function dialogueTextOf(shot = {}) {
  if (typeof shot?.dialogueVerbatim === 'string' && shot.dialogueVerbatim.trim()) {
    return shot.dialogueVerbatim;
  }
  return typeof shot?.dialogue === 'string' ? shot.dialogue : '';
}

function normalizeSeamMode(raw) {
  const mode = String(raw || 'hardcut').trim().toLowerCase();
  if (mode === 'tail_relay' || mode === 'tailframe' || mode === 'relay') return 'tail_relay';
  if (mode === 'hardcut' || mode === 'independent' || mode === '') return 'hardcut';
  return mode;
}

function buildSeamAssets(seg = {}, mode = 'hardcut') {
  const assets = [];
  const segId = seg?.id || 'SEG';
  if (mode === 'tail_relay') {
    const tail = resolveTailFrameAvailability(seg);
    if (tail.available && tail.tailFrame) {
      assets.push({
        role: 'tail_frame',
        id: tail.tailFrame.id,
        name: tail.tailFrame.name,
        uri: tail.tailFrame.uri,
      });
    } else if (seg?.firstFrame) {
      assets.push({
        role: 'tail_frame',
        id: `${segId}_tail_frame`,
        uri: String(seg.firstFrame),
      });
    }
  }
  const refs = Array.isArray(seg?.referenceImages) ? seg.referenceImages : [];
  refs.forEach((ref, idx) => {
    if (typeof ref === 'string' && ref.trim()) {
      assets.push({ role: 'character', id: `${segId}_ref_${idx + 1}`, uri: ref.trim() });
    } else if (ref && typeof ref === 'object') {
      assets.push({
        role: ref.role || ref.purpose || ref.type || 'character',
        id: ref.id || ref.assetId || `${segId}_ref_${idx + 1}`,
        name: ref.name || ref.label,
        uri: ref.uri || ref.url || ref.mediaUrl || ref.relPath || ref.outputPath || ref.path || ref.dataUri || ref.filePath || '',
      });
    }
  });
  return assets;
}

// 派发门：生视频前逐字台词+每段首帧齐全（显式硬切不强制首帧，尾帧接力与参考图共存）；生图前额度双池；服装锁；成片QC门
export function checkVideoDispatch(pkg = {}) {
  const errors = [];
  const segments = Array.isArray(pkg?.segments) ? pkg.segments : [];
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const hasExplicitSeam = seg.seamMode !== undefined && seg.seamMode !== null && String(seg.seamMode).trim() !== '';
    const mode = normalizeSeamMode(seg.seamMode);
    if (hasExplicitSeam) {
      const seamCheck = checkSeamMode(seg);
      if (!seamCheck.ok) errors.push(...(seamCheck.errors || []));
    }
    const isExplicitHardcut = hasExplicitSeam && mode === 'hardcut';
    const isTailRelay = mode === 'tail_relay';
    const tailInfo = isTailRelay ? resolveTailFrameAvailability(seg) : null;
    const hasAnchorFrame = Boolean(seg.firstFrame || tailInfo?.available);
    if (!isExplicitHardcut && !hasAnchorFrame) {
      errors.push(`${seg.id || 'SEG'} 缺首帧`);
    }
    const shots = Array.isArray(seg.shots) ? seg.shots : [];
    for (const shot of shots) {
      if (!shot || typeof shot !== 'object') continue;
      const hasVerbatim = shot.dialogueVerbatim === true
        || (typeof shot.dialogueVerbatim === 'string' && shot.dialogueVerbatim.trim().length > 0);
      if (shot.dialogue && !hasVerbatim) {
        errors.push(`${shot.id || 'SHOT'} 台词未逐字锁定`);
      }
    }
  }
  if (!segments.length) errors.push('无段规划');
  return { ok: !errors.length, errors, code: errors.length ? 'DISPATCH_GATE_BLOCKED' : null };
}

export function checkImageQuota(pools = [], needed = 0) {
  const list = Array.isArray(pools) ? pools : [];
  const total = list.reduce((s, p) => s + (p?.remaining || 0), 0);
  return { ok: total >= needed, total, needed, errors: total >= needed ? [] : [`额度不足 ${total}<${needed} 先查双池`] };
}

export function checkWardrobeLock(characters = [], shots = []) {
  const errors = [];
  const chars = Array.isArray(characters) ? characters : [];
  const shotList = Array.isArray(shots) ? shots : [];
  const lock = Object.fromEntries(chars.map((c) => [c?.name, c?.wardrobe]));
  for (const s of shotList) {
    for (const [name, w] of Object.entries(s?.wardrobe || {})) {
      if (lock[name] && w !== lock[name]) errors.push(`${s.id} ${name} 服装 ${w}≠卡 ${lock[name]}`);
    }
  }
  return { ok: !errors.length, errors };
}

export function checkFinalQc(qc = {}) {
  const errors = [];
  if (!qc.transcriptChecked) errors.push('未转写对台词');
  if (!qc.framesChecked) errors.push('未抽帧QC');
  if (!qc.continuityChecked) errors.push('未查尾帧接力断点');
  return { ok: !errors.length, errors, code: errors.length ? 'FINAL_QC_BLOCKED' : null };
}

export function checkVoiceLock(characters = []) {
  const list = Array.isArray(characters) ? characters : [];
  const errors = list
    .filter((c) => {
      const idn = normalizeVoiceIdentity(c);
      return !idn.hasReferenceAudio && !idn.hasTtsVoiceId;
    })
    .map((c) => `${c?.name || c?.title || c?.data?.name || c?.id || '角色'} 声线未锁（缺参考音/TTS ID）`);
  return { ok: !errors.length, errors };
}

const CN_DIGITS = Object.freeze({
  零: 0, 〇: 0,
  一: 1, 壹: 1,
  二: 2, 两: 2, 贰: 2,
  三: 3, 叁: 3,
  四: 4, 肆: 4,
  五: 5, 伍: 5,
  六: 6, 陆: 6,
  七: 7, 柒: 7,
  八: 8, 捌: 8,
  九: 9, 玖: 9,
});
const CN_SMALL_UNITS = Object.freeze({
  十: 10, 拾: 10,
  百: 100, 佰: 100,
  千: 1000, 仟: 1000,
});
const CN_BIG_UNITS = Object.freeze({
  万: 10000, 萬: 10000,
  亿: 100000000, 億: 100000000,
});
const CN_UNIT_MAP = Object.freeze({ ...CN_SMALL_UNITS, ...CN_BIG_UNITS });

function parseChineseInteger(str) {
  if (!str) return 0;
  let hasUnit = false;
  for (const ch of str) {
    if (ch in CN_UNIT_MAP) {
      hasUnit = true;
      break;
    }
  }
  if (!hasUnit) {
    const digits = [...str].map((ch) => CN_DIGITS[ch]).filter((d) => d !== undefined).join('');
    return digits ? Number(digits) : 0;
  }
  let result = 0;
  let section = 0;
  let num = 0;
  let hasZero = false;
  let lastUnit = 0;
  for (const ch of str) {
    if (ch in CN_DIGITS) {
      const d = CN_DIGITS[ch];
      if (d === 0) {
        hasZero = true;
        num = 0;
      } else {
        num = d;
      }
    } else if (ch in CN_SMALL_UNITS) {
      const u = CN_SMALL_UNITS[ch];
      if (num === 0) num = 1;
      section += num * u;
      num = 0;
      lastUnit = u;
      hasZero = false;
    } else if (ch in CN_BIG_UNITS) {
      const u = CN_BIG_UNITS[ch];
      section += num;
      num = 0;
      if (section === 0) section = 1;
      if (u === 100000000) {
        result = (result + section) * u;
      } else {
        result += section * u;
      }
      section = 0;
      lastUnit = u;
      hasZero = false;
    }
  }
  if (num > 0 && !hasZero && lastUnit >= 100) {
    num *= lastUnit / 10;
  }
  return result + section + num;
}

function parseChineseNumber(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const dotIdx = s.indexOf('点');
  if (dotIdx > 0 && dotIdx < s.length - 1) {
    const intPart = parseChineseInteger(s.slice(0, dotIdx));
    const fracDigits = [...s.slice(dotIdx + 1)].map((ch) => CN_DIGITS[ch]);
    if (fracDigits.every((d) => d !== undefined)) {
      return String(Number(`${intPart}.${fracDigits.join('')}`));
    }
  }
  return String(parseChineseInteger(s));
}

const NUMBER_TOKEN_RE = /(\d+(?:\.\d+)?)\s*([十百千万亿拾佰仟萬億])?|([零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]+(?:点[零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖]+)?)/g;

export function extractNormalizedNumbers(text = '') {
  const out = [];
  const src = String(text ?? '');
  for (const m of src.matchAll(NUMBER_TOKEN_RE)) {
    if (m[1] !== undefined) {
      const base = Number(m[1]);
      if (!Number.isFinite(base)) continue;
      const mult = m[2] ? CN_UNIT_MAP[m[2]] : 1;
      out.push(String(base * mult));
    } else if (m[3]) {
      const parsed = parseChineseNumber(m[3]);
      if (parsed !== null && parsed !== 'NaN') out.push(parsed);
    }
  }
  return out;
}

export function checkTranscriptNumbers(transcript = '', script = '') {
  const scriptNums = extractNormalizedNumbers(script);
  const transcriptNums = new Set(extractNormalizedNumbers(transcript));
  const missing = scriptNums.filter((n) => !transcriptNums.has(n));
  return {
    ok: !missing.length,
    missing,
    errors: missing.map((n) => `台词数字 ${n} 未在成片转写出现，拦截重跑`),
  };
}

export function estimateDialogueSeconds(text = '', mood = 'normal') {
  const rate = { slow: 3, normal: CHINESE_CHARS_PER_SEC_MAX, fast: 5.5 }[mood] || CHINESE_CHARS_PER_SEC_MAX;
  const est = estimateDialogueDuration(text, {
    minCharsPerSec: rate,
    maxCharsPerSec: rate,
    actionBufferSec: 0.5,
  });
  return +(est.minSec + est.pauseSec).toFixed(2);
}

export function planSegmentDuration(seg = {}, options = undefined, engine = undefined) {
  const resolvedEngine = engine || seg?.engine || 'flow';
  const capSec = getSegmentCapSec(resolvedEngine);
  const rawOptions = Array.isArray(options) && options.length ? options : [6, 8, 10, 12];
  const allowed = rawOptions
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0 && n <= capSec)
    .sort((a, b) => a - b);
  const shots = Array.isArray(seg?.shots) ? seg.shots : [];
  const total = +shots
    .reduce((a, s) => a + estimateDialogueSeconds(dialogueTextOf(s), s?.mood), 0)
    .toFixed(2);
  const dur = allowed.find((o) => o >= total) ?? null;
  const ok = dur !== null;
  const maxLabel = resolvedEngine === 'flow' ? `${FLOW_CLIP_SEC}s` : `${capSec}s`;
  return {
    engine: resolvedEngine,
    capSec,
    need: total,
    duration: dur,
    ok,
    errors: ok ? [] : [`${seg?.id || 'SEG'} 台词需${total.toFixed(1)}s超${resolvedEngine}上限${maxLabel}，拆段`],
  };
}

export function checkSeamMode(seg = {}) {
  const mode = normalizeSeamMode(seg?.seamMode);
  if (mode === 'first_frame_lock') {
    return { ok: false, mode, errors: [`${seg?.id || 'SEG'} 禁首帧锁构图，改硬切多参或尾帧接力`] };
  }
  if (mode === 'tail_relay') {
    const assets = buildSeamAssets(seg, mode);
    const coexist = Boolean(Array.isArray(seg?.referenceImages) && seg.referenceImages.length);
    if (assets.length > 0) {
      try {
        const bound = bindReferenceSlots(assets);
        const warnings = Array.isArray(bound.warnings)
          ? bound.warnings.map((w) => w.message || String(w))
          : [];
        return {
          ok: true,
          mode,
          coexist,
          requiresFirstFrame: true,
          slots: bound.slots,
          warnings,
        };
      } catch (err) {
        return { ok: false, mode, errors: [err.message] };
      }
    }
    return { ok: true, mode, coexist, requiresFirstFrame: true, warnings: [] };
  }
  return { ok: true, mode, requiresFirstFrame: false };
}
