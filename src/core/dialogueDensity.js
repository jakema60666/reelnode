/**
 * ReelNode - src/core/dialogueDensity.js
 * Executable dialogue density & retention checker for script -> storyboard -> Flow planning.
 *
 * Reuses `countDialogueUnits` from `./segmentRules.js` as the single source of truth
 * for spoken character counting.
 */

import { countDialogueUnits } from './segmentRules.js';

// Single exported threshold constants (SSOT for importer, planner, QC, and UI)
export const WARN_RETENTION = 0.90;
export const BLOCK_RETENTION = 0.75;
export const MIN_DIALOGUE_RATIO_DROP = 0.15;

export const DIALOGUE_DENSITY_THRESHOLDS = Object.freeze({
  WARN_RETENTION,
  BLOCK_RETENTION,
  MIN_DIALOGUE_RATIO_DROP,
});

const SENTENCE_SPLIT_RE = /[。！？!?；;…]+/;
const SPEAKER_PREFIX_RE = /^\s*([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_\s·•]{0,16}?)(?:\s*[（(][^）)]*[）)])?\s*[：:]\s*(.+)$/;
const NON_SPEAKER_KEYS = new Set([
  '角色', '人物', '场景', '场次', '镜头', '镜号', '分镜', '时间', '地点',
  '内景', '外景', '内', '外', '道具', '备注', '说明', '注', '提示', '标题',
  '剧名', '作者', '编剧', '音乐', '音效', '字幕', '特效', '转场', '淡入', '淡出',
  '动作', '画面', '描述', 'scene', 'shot', 'character', 'action', 'note', 'sfx', 'bgm',
]);

function round3(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1000) / 1000;
}

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function stripSpeakerPrefix(line) {
  const text = cleanStr(line);
  if (!text) return { speaker: '', text: '' };
  const m = SPEAKER_PREFIX_RE.exec(text);
  if (m) {
    const candidate = cleanStr(m[1]);
    if (candidate && !NON_SPEAKER_KEYS.has(candidate) && !NON_SPEAKER_KEYS.has(candidate.toLowerCase())) {
      return { speaker: candidate, text: cleanStr(m[2]) };
    }
  }
  return { speaker: '', text };
}

function countSentences(text) {
  const cleaned = cleanStr(text);
  if (!cleaned) return 0;
  const parts = cleaned
    .split(SENTENCE_SPLIT_RE)
    .map((s) => s.replace(/[「」『』“”"'，、,\s\-—()（）]/g, '').trim())
    .filter(Boolean);
  return parts.length || (countDialogueUnits(cleaned).effectiveChars > 0 ? 1 : 0);
}

/**
 * Extracts normalized dialogue entries and optional narrative text length from:
 * - raw string (screenplay or plain dialogue text)
 * - array of shot objects ({ id, dialogue, dialogues, speaker, visual, action })
 * - array of dialogue entry objects ({ speaker, text }) or strings
 */
function normalizeDialogueInput(input) {
  const entries = [];
  let narrativeChars = 0;

  if (typeof input === 'string') {
    const lines = input.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (/^(?:第\s*[0-9一二三四五六七八九十百]+\s*[场幕]|场次|场景|角色|人物|镜头|镜号|分镜|Scene|Shot|INT\.?|EXT\.?|※|#)/i.test(line)) {
        continue;
      }
      if (/^(?:[△▲▶•]|动作\s*[：:]|画面\s*[：:]|描述\s*[：:]|Action\s*[：:])/i.test(line)) {
        narrativeChars += countDialogueUnits(line.replace(/^(?:[△▲▶•]|动作\s*[：:]|画面\s*[：:]|描述\s*[：:]|Action\s*[：:])/i, '')).effectiveChars;
        continue;
      }
      if (/^(?:台词|对白|旁白|画外音|VO|OS|Dialogue)\s*[：:]/i.test(line)) {
        const body = cleanStr(line.replace(/^(?:台词|对白|旁白|画外音|VO|OS|Dialogue)\s*[：:]/i, ''));
        if (body) entries.push({ speaker: /^(?:旁白|画外音|VO|OS)/i.test(line) ? '旁白' : '', text: body, shotId: null });
        continue;
      }
      const quoteOnly = /^[“"「『](.+?)[”"」』]$/.exec(line);
      if (quoteOnly) {
        entries.push({ speaker: '', text: cleanStr(quoteOnly[1]), shotId: null });
        continue;
      }
      const parsed = stripSpeakerPrefix(line);
      if (parsed.speaker) {
        entries.push({ speaker: parsed.speaker, text: parsed.text, shotId: null });
      } else {
        narrativeChars += countDialogueUnits(line).effectiveChars;
      }
    }
    return { entries, narrativeChars };
  }

  if (Array.isArray(input)) {
    input.forEach((item, idx) => {
      if (typeof item === 'string') {
        const parsed = stripSpeakerPrefix(item);
        if (parsed.text) entries.push({ speaker: parsed.speaker, text: parsed.text, shotId: `line_${idx + 1}` });
        return;
      }
      if (!item || typeof item !== 'object') return;
      const shotId = cleanStr(item.shotId || item.id || item.segmentId) || `shot_${idx + 1}`;
      const visual = cleanStr(item.visual || item.action || item.description || '');
      if (visual) {
        narrativeChars += countDialogueUnits(visual).effectiveChars;
      }

      if (Array.isArray(item.dialogues) && item.dialogues.length > 0) {
        for (const d of item.dialogues) {
          if (typeof d === 'string') {
            const p = stripSpeakerPrefix(d);
            if (p.text) entries.push({ speaker: p.speaker, text: p.text, shotId });
          } else if (d && typeof d === 'object') {
            const t = cleanStr(d.text || d.dialogue || d.line);
            if (t) entries.push({ speaker: cleanStr(d.speaker || item.speaker), text: t, shotId });
          }
        }
        return;
      }

      if (Array.isArray(item.dialogueLines) && item.dialogueLines.length > 0) {
        for (const dl of item.dialogueLines) {
          const p = stripSpeakerPrefix(dl);
          if (p.text) {
            entries.push({
              speaker: p.speaker || cleanStr(item.speaker),
              text: p.text,
              shotId,
            });
          }
        }
        return;
      }

      const rawDlg = cleanStr(item.dialogue || item.text || item.line || '');
      if (rawDlg) {
        // Support slash-joined multi-turn dialogues emitted by scriptImporter
        const parts = rawDlg.includes(' / ') ? rawDlg.split(/\s+\/\s+/) : [rawDlg];
        for (const part of parts) {
          const p = stripSpeakerPrefix(part);
          if (p.text) {
            entries.push({
              speaker: p.speaker || cleanStr(item.speaker),
              text: p.text,
              shotId,
            });
          }
        }
      }
    });
    return { entries, narrativeChars };
  }

  if (input && typeof input === 'object') {
    if (Array.isArray(input.shots)) return normalizeDialogueInput(input.shots);
    if (Array.isArray(input.segments)) return normalizeDialogueInput(input.segments);
    if (Array.isArray(input.dialogues)) return normalizeDialogueInput(input.dialogues);
    if (typeof input.dialogue === 'string') return normalizeDialogueInput([input]);
    if (typeof input.rawText === 'string') return normalizeDialogueInput(input.rawText);
    if (typeof input.text === 'string') return normalizeDialogueInput(input.text);
  }

  return { entries, narrativeChars };
}

/**
 * Computes dialogue density metrics for a script text, dialogue list, or shot array.
 * Returns { charCount, rawCharCount, cjkChars, latinTokens, sentenceCount, turnCount, dialogueRatio, narrativeChars }.
 */
export function extractDialogueMetrics(input) {
  const { entries, narrativeChars } = normalizeDialogueInput(input);
  let charCount = 0;
  let cjkChars = 0;
  let latinTokens = 0;
  let rawCharCount = 0;
  let sentenceCount = 0;
  let turnCount = 0;

  let lastSpeaker = null;
  for (const entry of entries) {
    const text = cleanStr(entry.text);
    if (!text) continue;
    const units = countDialogueUnits(text);
    if (units.effectiveChars <= 0) continue;
    charCount += units.effectiveChars;
    cjkChars += units.cjkChars;
    latinTokens += units.latinTokens;
    rawCharCount += Array.from(text).length;
    sentenceCount += countSentences(text);

    // Count each explicit dialogue entry or speaker switch as a turn
    if (!entry.speaker || entry.speaker !== lastSpeaker || turnCount === 0) {
      turnCount += 1;
    }
    lastSpeaker = entry.speaker || `__turn_${turnCount}`;
  }

  charCount = round3(charCount);
  const totalNarrative = round3(narrativeChars);
  const denom = charCount + totalNarrative;
  const dialogueRatio = denom > 0 ? round3(charCount / denom) : 0;

  return {
    charCount,
    rawCharCount,
    cjkChars,
    latinTokens,
    sentenceCount,
    turnCount,
    narrativeChars: totalNarrative,
    dialogueRatio,
  };
}

/**
 * Evaluates dialogue retention & density between original source script/dialogue
 * and storyboard shots / planned Flow segments.
 *
 * @param {string|Array|object} sourceInput
 * @param {string|Array|object} targetShotsInput
 * @param {object} [opts]
 * @param {boolean} [opts.explicitlyTrimmed=false]
 * @param {boolean} [opts.confirmedTrim=false]
 * @param {string} [opts.trimReason='']
 * @param {number} [opts.warnRetention=WARN_RETENTION]
 * @param {number} [opts.blockRetention=BLOCK_RETENTION]
 */
export function evaluateDialogueDensity(sourceInput, targetShotsInput, opts = {}) {
  const warnRetention = Number.isFinite(Number(opts.warnRetention)) ? Number(opts.warnRetention) : WARN_RETENTION;
  const blockRetention = Number.isFinite(Number(opts.blockRetention)) ? Number(opts.blockRetention) : BLOCK_RETENTION;

  const source = extractDialogueMetrics(sourceInput);
  const storyboard = extractDialogueMetrics(targetShotsInput);

  const safeRatio = (actual, base) => {
    if (base <= 0) return 1;
    return round3(actual / base);
  };

  const charRetention = safeRatio(storyboard.charCount, source.charCount);
  const sentenceRetention = safeRatio(storyboard.sentenceCount, source.sentenceCount);
  const turnRetention = safeRatio(storyboard.turnCount, source.turnCount);

  const minRetention = source.charCount <= 0
    ? 1
    : round3(Math.min(charRetention, sentenceRetention, turnRetention));

  const densityDelta = {
    charDelta: round3(storyboard.charCount - source.charCount),
    sentenceDelta: storyboard.sentenceCount - source.sentenceCount,
    turnDelta: storyboard.turnCount - source.turnCount,
    dialogueRatioDelta: round3(storyboard.dialogueRatio - source.dialogueRatio),
  };

  // Detect explicit trim confirmation at global or per-shot level
  const targetShots = Array.isArray(targetShotsInput)
    ? targetShotsInput
    : (Array.isArray(targetShotsInput?.shots) ? targetShotsInput.shots : (Array.isArray(targetShotsInput?.segments) ? targetShotsInput.segments : []));
  const sourceShots = Array.isArray(sourceInput)
    ? sourceInput
    : (Array.isArray(sourceInput?.shots) ? sourceInput.shots : []);

  const shotConfirmed = targetShots.some((s) => s && (s.explicitlyTrimmed === true || s.confirmedTrim === true));
  const shotTrimReasons = targetShots
    .map((s) => cleanStr(s?.trimReason))
    .filter(Boolean);

  const explicitlyTrimmed = Boolean(opts.explicitlyTrimmed || opts.confirmedTrim || shotConfirmed);
  const confirmedTrim = Boolean(opts.confirmedTrim || opts.explicitlyTrimmed || shotConfirmed);
  const trimReason = cleanStr(opts.trimReason) || shotTrimReasons.join('；');

  // Pinpoint affected / trimmed / missing-dialogue shots
  const affectedShots = [];
  if (sourceShots.length > 0 && targetShots.length > 0) {
    const targetById = new Map();
    for (const ts of targetShots) {
      if (!ts || typeof ts !== 'object') continue;
      const tid = cleanStr(ts.shotId || ts.id || ts.parentShotId || ts.segmentId);
      if (tid) {
        const list = targetById.get(tid) || [];
        list.push(ts);
        targetById.set(tid, list);
      }
      if (Array.isArray(ts.mergedFromShotIds)) {
        for (const mid of ts.mergedFromShotIds) {
          const list = targetById.get(mid) || [];
          list.push(ts);
          targetById.set(mid, list);
        }
      }
    }

    sourceShots.forEach((src, idx) => {
      const srcId = cleanStr(src?.shotId || src?.id) || `shot_${idx + 1}`;
      const srcMetrics = extractDialogueMetrics([src]);
      if (srcMetrics.charCount <= 0) return;
      const matched = targetById.get(srcId) || (targetShots[idx] ? [targetShots[idx]] : []);
      const actualMetrics = matched.length > 0 ? extractDialogueMetrics(matched) : extractDialogueMetrics([]);
      const retention = safeRatio(actualMetrics.charCount, srcMetrics.charCount);
      const isTrimConfirmed = Boolean(
        explicitlyTrimmed || matched.some((m) => m && (m.explicitlyTrimmed || m.confirmedTrim)),
      );
      if (retention < warnRetention) {
        affectedShots.push({
          shotId: srcId,
          status: retention < blockRetention && !isTrimConfirmed ? 'block' : 'warn',
          expectedChars: srcMetrics.charCount,
          actualChars: actualMetrics.charCount,
          charDelta: round3(actualMetrics.charCount - srcMetrics.charCount),
          charRetention: retention,
          missingSnippet: matched.length === 0 ? '分镜缺失' : cleanStr(src.dialogue || '').slice(0, 60),
          explicitlyTrimmed: isTrimConfirmed,
          trimReason: cleanStr(matched.find((m) => m?.trimReason)?.trimReason) || trimReason,
        });
      }
    });
  } else if (minRetention < warnRetention) {
    // Fallback: locate empty or heavily shrunk shots in target array
    targetShots.forEach((ts, idx) => {
      if (!ts || typeof ts !== 'object') return;
      const sid = cleanStr(ts.shotId || ts.id || ts.segmentId) || `shot_${idx + 1}`;
      const m = extractDialogueMetrics([ts]);
      const isTrimConfirmed = Boolean(explicitlyTrimmed || ts.explicitlyTrimmed || ts.confirmedTrim);
      if (m.charCount === 0 && source.charCount > 0) {
        affectedShots.push({
          shotId: sid,
          status: minRetention < blockRetention && !isTrimConfirmed ? 'block' : 'warn',
          expectedChars: null,
          actualChars: 0,
          charDelta: null,
          charRetention: 0,
          missingSnippet: '该镜对白为空或可能被压缩丢失',
          explicitlyTrimmed: isTrimConfirmed,
          trimReason: cleanStr(ts.trimReason) || trimReason,
        });
      }
    });
    if (affectedShots.length === 0) {
      affectedShots.push({
        shotId: 'ALL_SHOTS',
        status: minRetention < blockRetention && !explicitlyTrimmed ? 'block' : 'warn',
        expectedChars: source.charCount,
        actualChars: storyboard.charCount,
        charDelta: densityDelta.charDelta,
        charRetention,
        missingSnippet: '整体分镜对白密度低于原剧本基准',
        explicitlyTrimmed,
        trimReason,
      });
    }
  }

  const belowBlock = source.charCount > 0 && minRetention < blockRetention;
  const belowWarn = source.charCount > 0 && minRetention < warnRetention;
  const ratioDropped = source.dialogueRatio > 0 && densityDelta.dialogueRatioDelta < -MIN_DIALOGUE_RATIO_DROP;

  let status = 'pass';
  const issues = [];
  const warnings = [];

  if (belowBlock && !explicitlyTrimmed) {
    status = 'block';
    const msg = `对白保留率过低（最低 ${(minRetention * 100).toFixed(1)}% < 阻断阈值 ${(blockRetention * 100).toFixed(0)}%，字数 ${(charRetention * 100).toFixed(1)}%，句数 ${(sentenceRetention * 100).toFixed(1)}%，轮次 ${(turnRetention * 100).toFixed(1)}%），且未显式确认删改，门禁已拦截。`;
    const issue = {
      code: 'DIALOGUE_DENSITY_BLOCKED',
      severity: 'error',
      message: msg,
      affectedShotIds: affectedShots.map((a) => a.shotId),
      suggestion: '请补回缺失对白，或在确认需要精简时勾选「显式确认删改」并填写 trimReason。',
    };
    issues.push(issue);
    warnings.push(issue);
  } else if (belowBlock && explicitlyTrimmed) {
    status = 'warn';
    const msg = `已显式确认删改（原因：${trimReason || '未填写'}），对白保留率 ${(minRetention * 100).toFixed(1)}%（字数变化 ${densityDelta.charDelta}），告警放行。`;
    const issue = {
      code: 'DIALOGUE_DENSITY_CONFIRMED_TRIM',
      severity: 'warning',
      message: msg,
      affectedShotIds: affectedShots.map((a) => a.shotId),
      suggestion: '请确认删改后的关键信息与伏笔仍在后续镜头中保留。',
    };
    issues.push(issue);
    warnings.push(issue);
  } else if (belowWarn) {
    status = 'warn';
    const msg = `对白密度低于告警阈值（最低 ${(minRetention * 100).toFixed(1)}% < ${(warnRetention * 100).toFixed(0)}%，字数 ${(charRetention * 100).toFixed(1)}%，句数 ${(sentenceRetention * 100).toFixed(1)}%，轮次 ${(turnRetention * 100).toFixed(1)}%）。`;
    const issue = {
      code: 'DIALOGUE_DENSITY_WARN',
      severity: 'warning',
      message: msg,
      affectedShotIds: affectedShots.map((a) => a.shotId),
      suggestion: '检查拆分/合并过程是否发生静默删减或合并丢失。',
    };
    issues.push(issue);
    warnings.push(issue);
  } else if (ratioDropped) {
    status = 'warn';
    const msg = `对白占比明显稀释（${(source.dialogueRatio * 100).toFixed(1)}% → ${(storyboard.dialogueRatio * 100).toFixed(1)}%，下降 ${(Math.abs(densityDelta.dialogueRatioDelta) * 100).toFixed(1)}%）。`;
    const issue = {
      code: 'DIALOGUE_RATIO_DILUTED',
      severity: 'warning',
      message: msg,
      affectedShotIds: affectedShots.map((a) => a.shotId),
      suggestion: '检查是否过度扩写了画面动作或插入了冗余空镜头。',
    };
    issues.push(issue);
    warnings.push(issue);
  }

  const verbatim = evaluateDialogueVerbatim(sourceInput, targetShotsInput, opts);
  if (source.charCount > 0 && verbatim.errorCount > 0 && status === 'pass') {
    status = opts.verbatimStrict ? 'block' : 'warn';
    const issue={code:'DIALOGUE_VERBATIM_MISMATCH',severity:opts.verbatimStrict?'error':'warning',
      message:`逐句台词指纹不匹配：${verbatim.errorCount} 句相似度 <0.80（等长换词/错位），最低 ${(verbatim.minSimilarity*100).toFixed(1)}%。`,
      affectedShotIds:[],suggestion:'逐字恢复原台词，或显式确认改写。'};
    issues.push(issue); warnings.push(issue);
  }
  return {
    verbatim,
    ok: status !== 'block',
    passed: status === 'pass',
    blocked: status === 'block',
    status,
    thresholds: {
      WARN_RETENTION: warnRetention,
      BLOCK_RETENTION: blockRetention,
      MIN_DIALOGUE_RATIO_DROP,
    },
    source,
    storyboard,
    charCount: storyboard.charCount,
    sentenceCount: storyboard.sentenceCount,
    turnCount: storyboard.turnCount,
    dialogueRatio: storyboard.dialogueRatio,
    charRetention,
    sentenceRetention,
    turnRetention,
    minRetention,
    densityDelta,
    explicitlyTrimmed,
    confirmedTrim,
    trimReason,
    affectedShots,
    issues,
    warnings,
  };
}

// ---- Deep-reference P0: verbatim line fingerprint (catches equal-length rewrites) ----
function normLine(t){return cleanStr(t).replace(/[「」『』“”"'\s]/g,'');}
function lcsLen(a,b){const A=[...a],B=[...b];let prev=new Array(B.length+1).fill(0);
 for(const ca of A){let cur=[0];for(let j=0;j<B.length;j++)cur.push(ca===B[j]?prev[j]+1:Math.max(prev[j+1],cur[j]));prev=cur;}
 return prev[B.length];}
export function dialogueLineSimilarity(a,b){const x=normLine(a),y=normLine(b);
 if(!x&&!y)return 1; if(!x||!y)return 0; return round3(lcsLen(x,y)/Math.max([...x].length,[...y].length));}
export function evaluateDialogueVerbatim(sourceInput,targetInput,opts={}){
 const src=normalizeDialogueInput(sourceInput).entries.map(e=>e.text).filter(Boolean);
 const tgt=normalizeDialogueInput(targetInput).entries.map(e=>e.text).filter(Boolean);
 const warn=Number(opts.verbatimWarn??0.95), block=Number(opts.verbatimBlock??0.80);
 const joined=tgt.map(normLine).join('');
 const lines=src.map((line,i)=>{let best=0,bestIdx=-1;
   if(joined.includes(normLine(line))) best=1;
   tgt.forEach((t,j)=>{const s=dialogueLineSimilarity(line,t);if(s>best){best=s;bestIdx=j;}});
   if(best<1 && joined) best=Math.max(best, round3(lcsLen(normLine(line),joined)/Math.max(1,[...normLine(line)].length)));
   return {index:i,line,similarity:best,matchedIndex:bestIdx,
     status:best<block?'error':best<warn?'warning':'pass'};});
 const unauthorized=tgt.filter(t=>!src.some(s=>dialogueLineSimilarity(s,t)>=block));
 const minSimilarity=lines.length?Math.min(...lines.map(l=>l.similarity)):1;
 return {lines,unauthorized,minSimilarity:round3(minSimilarity),
   errorCount:lines.filter(l=>l.status==='error').length,
   warningCount:lines.filter(l=>l.status==='warning').length,
   blocked:lines.some(l=>l.status==='error')||unauthorized.length>0};
}
