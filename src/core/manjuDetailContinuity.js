/**
 * ReelNode - src/core/manjuDetailContinuity.js
 * 漫剧细节连续性校验（12 项）：尾帧接力已在 PR#36 落地，本模块补齐其余 11 项
 * 并做尾帧集成检查。纯函数、零依赖、确定性判定，不调用模型。
 *
 * 规则来源（agy 蜂群深度参考开源，2026-12-27 提炼，零抄码）：
 *  - shuohao novel-staging / novel-storyboard：世界坐标站位、同侧防叠位、
 *    eyeline 必填、景别枚举、空镜 characters=[]、禁双胞胎、禁三视图直喂视频
 *  - Toonflow shotCraft / shotDesign / lightingAndColor / sound /
 *    segmentationAndAssembly：180° 轴线、越轴须建立过程、对切视线左右对应、
 *    跨段衔接三选一、跨段禁硬接未完成动作、单场单光向、受光继承、
 *    声场三选一、音色块冻结
 *  - huobao extractor / storyboard-breaker / character-stylings：
 *    造型卡分级绑定、换装锁脸派生、道具关键件上限
 *  - drama-skills editing-guide / stage-contract / voice-direction：
 *    字幕安全区（竖屏底边 24% / 横屏 9%）、单行字数、VO 闭口、
 *    BGM 淡入淡出与骤静、响度 ±1 LU / 真峰 -1.5 dBTP、抽卡脸分止损
 *
 * 输入 segment 字段（全部可选，缺字段只在该规则必需时报 warning，不臆造）：
 *  { id, sceneId|location, timeOfDay, durationSec, aspectRatio,
 *    characters: [{ name, screenSide:'left'|'right'|'center',
 *      eyeline:'left'|'right'|'camera'|'down'|..., wardrobe, hair, makeup,
 *      ageBand, faceScore, identityLock, scarSide:'left'|'right' }],
 *    props: [{ name, state, holder, hand:'left'|'right', damaged }],
 *    lighting: { landmark, direction, colorTempK },
 *    shotScale|size, angleDeg, subjectType,
 *    action: { phase:'unfinished'|'stable', state },
 *    audio: { roomProfile, reverb, loudnessLufs, truePeakDbtp,
 *      bgm: { fadeInSec, fadeOutSec, duckDb, abruptCut, suddenSilence } },
 *    subtitle: { bottomPct, lines: [{ text, durationSec }] },
 *    dialogueSpeakers: [name], voiceOver, lipsClosed, lipsMoving,
 *    transition, isInsert, headMarginSec, tailMarginSec,
 *    tailFrame: { available }, firstFrameRef, relayDecision,
 *    referenceKind, twinBanDeclared, stateChangeNote, axisCrossing }
 */

export const MANJU_DETAIL_SCHEMA_VERSION = '1.0.0';

export const DETAIL_CATEGORIES = Object.freeze([
  'tail_frame_relay',
  'axis_blocking',
  'prop_state',
  'wardrobe_hair_makeup',
  'lighting_color_time',
  'shot_scale',
  'eyeline',
  'action_relay',
  'audio_room_bgm',
  'subtitle_lipsync',
  'transition_insert',
  'identity_age_qc',
]);

export const DETAIL_CATEGORY_LABELS = Object.freeze({
  tail_frame_relay: '尾帧接力',
  axis_blocking: '站位轴线',
  prop_state: '道具状态',
  wardrobe_hair_makeup: '服装发型妆容',
  lighting_color_time: '光向色温时段',
  shot_scale: '景别衔接',
  eyeline: '视线对切',
  action_relay: '动作接力',
  audio_room_bgm: '声音混响/BGM',
  subtitle_lipsync: '字幕安全区/口型',
  transition_insert: '转场垫场',
  identity_age_qc: '年龄同脸QC',
});

// 景别档位：数值越大越近。跨段衔接三选一要求景别差 >= 2 档（Toonflow）。
export const SHOT_SCALE_RANKS = Object.freeze({
  'extreme-wide': 0, '大远景': 0,
  wide: 1, '远景': 1, '全景': 1,
  medium: 2, '中景': 2,
  'medium-close': 3, '中近景': 3, '近景': 3,
  close: 4, '特写': 4,
  'extreme-close': 5, '大特写': 5,
});

export const DETAIL_THRESHOLDS = Object.freeze({
  colorTempWarnK: 800,
  colorTempErrorK: 1500,
  shotScaleMinDiff: 2,
  angleMinDiffDeg: 90,
  sameScaleRunWarn: 3,
  headTailMarginSec: 0.5,
  loudnessToleranceLu: 1,
  truePeakMaxDbtp: -1.5,
  bgmDuckMaxDb: -16, // 有对白时 BGM 至少低于原声 16dB
  subtitleBottomPortraitPct: 24,
  subtitleBottomLandscapePct: 9,
  subtitleBottomTolerancePct: 3,
  subtitleMaxCharsPortrait: 12,
  subtitleMaxCharsLandscape: 22,
  subtitleMinSecPerChar: 0.08,
  insertMinSec: 0.5,
  faceScoreReject: 1,
  faceScoreMin: 3,
});

const TRANSITION_RE = /(?:transition|转场|淡入|淡出|叠化|黑场|闪回|时间跳转|次日|第二天|片刻后|空镜|声桥|建立镜头|establishing)/i;
const GENERATED_TRANSITION_RE = /(?:淡入淡出|叠化转场|闪白转场|转场特效|fade\s*(?:in|out)\s*transition|dissolve\s*transition)/i;
const CHANGE_NOTE_RE = /(?:换装|换上|脱下|卸妆|补妆|梳头|扎发|散发|修复|修好|包扎|换手|递给|接过|放下|捡起|收起)/;

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function segLabel(seg, idx) {
  return cleanStr(seg?.id || seg?.shotId || seg?.segmentId) || `S${idx + 1}`;
}
function sceneKey(seg) {
  return cleanStr(seg?.sceneId || seg?.location || seg?.scene);
}
function charsOf(seg) {
  return Array.isArray(seg?.characters) ? seg.characters.filter((c) => c && cleanStr(c.name)) : [];
}
function propsOf(seg) {
  return Array.isArray(seg?.props) ? seg.props.filter((p) => p && cleanStr(p.name)) : [];
}
function hasChangeNote(seg) {
  return seg?.stateChanged === true || CHANGE_NOTE_RE.test(cleanStr(seg?.stateChangeNote) + ' ' + cleanStr(seg?.action?.state) + ' ' + cleanStr(seg?.note));
}
function hasTransition(prev, curr) {
  if (curr?.isInsert === true || prev?.isInsert === true) return true;
  const t = cleanStr(curr?.transition) + ' ' + cleanStr(prev?.transitionOut);
  if (t.trim() && t.trim().toLowerCase() !== 'none') return true;
  return TRANSITION_RE.test(t + ' ' + cleanStr(curr?.note));
}
export function shotScaleRank(seg) {
  const key = cleanStr(seg?.shotScale || seg?.size || seg?.shotSize).toLowerCase();
  return key in SHOT_SCALE_RANKS ? SHOT_SCALE_RANKS[key] : null;
}
export function isPortrait(seg, opts = {}) {
  const ar = cleanStr(seg?.aspectRatio || opts.aspectRatio);
  if (ar === '9:16' || ar === '3:4') return true;
  if (ar === '16:9' || ar === '4:3') return false;
  const w = num(seg?.width); const h = num(seg?.height);
  if (w && h) return h > w;
  return opts.portrait !== false; // 漫剧默认竖屏
}
export function subtitleSafeArea(seg = {}, opts = {}) {
  const portrait = isPortrait(seg, opts);
  return Object.freeze({
    portrait,
    bottomPct: portrait ? DETAIL_THRESHOLDS.subtitleBottomPortraitPct : DETAIL_THRESHOLDS.subtitleBottomLandscapePct,
    maxCharsPerLine: portrait ? DETAIL_THRESHOLDS.subtitleMaxCharsPortrait : DETAIL_THRESHOLDS.subtitleMaxCharsLandscape,
  });
}

function issue(list, category, severity, from, to, message, suggestion) {
  list.push(Object.freeze({
    id: `${category}:${list.length + 1}`,
    category,
    categoryLabel: DETAIL_CATEGORY_LABELS[category],
    severity,
    fromSegmentId: from,
    toSegmentId: to,
    message,
    suggestion,
  }));
}

/** 单段内检查：字幕、口型、BGM、响度、空镜、同脸分、三视图直喂。 */
function checkSingle(seg, idx, opts, issues) {
  const id = segLabel(seg, idx);
  const chars = charsOf(seg);

  // identity_age_qc：抽卡脸分止损（任一项 =1 弃，脸 <3 不过）
  for (const c of chars) {
    const fs = num(c.faceScore);
    if (fs != null && fs <= DETAIL_THRESHOLDS.faceScoreReject) {
      issue(issues, 'identity_age_qc', 'error', id, id,
        `${c.name} 脸分 ${fs}（换脸/漂移级），必须弃用重抽`,
        '改词→改参考→拆镜逐档止损，不要带病进成片');
    } else if (fs != null && fs < DETAIL_THRESHOLDS.faceScoreMin) {
      issue(issues, 'identity_age_qc', 'error', id, id,
        `${c.name} 脸分 ${fs} 低于 ${DETAIL_THRESHOLDS.faceScoreMin}，同脸不达标`,
        '换参考图或重抽，脸/光/空间任一 <3 不进粗剪');
    }
  }
  if (cleanStr(seg?.referenceKind) === 'multi_view_board' || cleanStr(seg?.referenceKind) === 'turnaround_sheet') {
    issue(issues, 'identity_age_qc', 'error', id, id,
      '三视图/多视图拼板被直接当视频人物参考，加剧 ID 漂移与双胞胎',
      '视频改挂单视角大头照+全身照；四视图设定表只作生图参考');
  }
  if (chars.length >= 2 && seg?.twinBanDeclared !== true && seg?.hasTwins !== true) {
    issue(issues, 'identity_age_qc', 'warning', id, id,
      `同框 ${chars.length} 人未声明禁双胞胎约束`,
      '多人段补「禁止外形着装配饰完全一致的人物」；真双胞胎剧情显式豁免');
  }

  // subtitle_lipsync
  const sub = seg?.subtitle;
  if (sub && typeof sub === 'object') {
    const safe = subtitleSafeArea(seg, opts);
    const bottom = num(sub.bottomPct);
    if (bottom != null && Math.abs(bottom - safe.bottomPct) > DETAIL_THRESHOLDS.subtitleBottomTolerancePct) {
      issue(issues, 'subtitle_lipsync', 'error', id, id,
        `字幕底边 ${bottom}% 偏离${safe.portrait ? '竖屏' : '横屏'}安全区 ${safe.bottomPct}%`,
        '按安全区基线布局，避开底边、右缘与人脸');
    }
    for (const line of Array.isArray(sub.lines) ? sub.lines : []) {
      const text = cleanStr(line?.text);
      const visible = [...text.replace(/\s/g, '')].length;
      if (visible > safe.maxCharsPerLine) {
        issue(issues, 'subtitle_lipsync', 'warning', id, id,
          `字幕单行 ${visible} 字超过${safe.portrait ? '竖屏' : '横屏'}上限 ${safe.maxCharsPerLine} 字：「${text.slice(0, 20)}」`,
          '按停顿拆行，不在词中腰斩');
      }
      const dur = num(line?.durationSec);
      if (dur != null && visible > 0 && dur < visible * DETAIL_THRESHOLDS.subtitleMinSecPerChar) {
        issue(issues, 'subtitle_lipsync', 'warning', id, id,
          `字幕显示 ${dur}s 不够读完 ${visible} 字（至少 ${(visible * DETAIL_THRESHOLDS.subtitleMinSecPerChar).toFixed(2)}s）`,
          '放宽字幕时间窗或拆成两条');
      }
    }
  }
  if (seg?.voiceOver === true && (seg?.lipsMoving === true || seg?.lipsClosed === false)) {
    issue(issues, 'subtitle_lipsync', 'error', id, id,
      'VO/旁白/心声段正脸角色未闭口，听者会随旁白张嘴',
      '明写唇形完全闭合，或改侧脸/背身避让');
  }
  const speakers = Array.isArray(seg?.dialogueSpeakers) ? seg.dialogueSpeakers.filter(Boolean) : [];
  if (speakers.length > 1) {
    issue(issues, 'subtitle_lipsync', 'warning', id, id,
      `一镜塞入 ${speakers.length} 人对答（${speakers.join('、')}），口型易串`,
      '一镜一说话人，正反打拆镜，不说话者写明嘴唇静止');
  }

  // audio_room_bgm（单段）
  const audio = seg?.audio || {};
  const bgm = audio.bgm || {};
  const dur = num(seg?.durationSec);
  const fadeIn = num(bgm.fadeInSec) ?? 0;
  const fadeOut = num(bgm.fadeOutSec) ?? 0;
  if (fadeIn < 0 || fadeOut < 0) {
    issue(issues, 'audio_room_bgm', 'error', id, id, 'BGM 淡入/淡出为负数', '淡入淡出调回非负');
  } else if (dur != null && fadeIn + fadeOut > dur) {
    issue(issues, 'audio_room_bgm', 'warning', id, id,
      `BGM 淡入+淡出 ${fadeIn + fadeOut}s 超过段长 ${dur}s`,
      '淡入淡出收回段长内；骤静用淡出 0 显式切断');
  }
  if (bgm.abruptCut === true && bgm.suddenSilence !== true) {
    issue(issues, 'audio_room_bgm', 'warning', id, id,
      'BGM 断点骤停但未声明骤静留白',
      '反转留白处显式标 suddenSilence（淡出 0），否则补淡出');
  }
  const duck = num(bgm.duckDb);
  if (duck != null && speakers.length > 0 && duck > DETAIL_THRESHOLDS.bgmDuckMaxDb) {
    issue(issues, 'audio_room_bgm', 'warning', id, id,
      `有对白时 BGM 仅低于原声 ${Math.abs(duck)}dB，会盖台词`,
      '对白处 BGM 从低于原声 16–20dB 起试');
  }
  const lufs = num(audio.loudnessLufs);
  const target = num(opts.loudnessTargetLufs) ?? -19;
  if (lufs != null && Math.abs(lufs - target) > DETAIL_THRESHOLDS.loudnessToleranceLu) {
    issue(issues, 'audio_room_bgm', 'warning', id, id,
      `响度 ${lufs} LUFS 偏离目标 ${target} 超过 ±${DETAIL_THRESHOLDS.loudnessToleranceLu} LU`,
      '对白先拉齐约 -19 LUFS 再限幅复测');
  }
  const peak = num(audio.truePeakDbtp);
  if (peak != null && peak > DETAIL_THRESHOLDS.truePeakMaxDbtp) {
    issue(issues, 'audio_room_bgm', 'warning', id, id,
      `真峰 ${peak} dBTP 超过 ${DETAIL_THRESHOLDS.truePeakMaxDbtp} dBTP`,
      '限幅后复测真峰');
  }

  // prop_state（单段）：同手双持
  const handUse = new Map();
  for (const p of propsOf(seg)) {
    if (cleanStr(p.holder) && cleanStr(p.hand)) {
      const key = `${cleanStr(p.holder)}:${cleanStr(p.hand)}`;
      if (handUse.has(key)) {
        issue(issues, 'prop_state', 'error', id, id,
          `${p.holder} ${p.hand} 手同时持「${handUse.get(key)}」与「${p.name}」`,
          '同手只持一物，拆拍或补放下过渡');
      } else handUse.set(key, cleanStr(p.name));
    }
  }

  // transition_insert（单段）
  if (seg?.isInsert === true && chars.length > 0) {
    issue(issues, 'transition_insert', 'error', id, id,
      `空镜垫场却带 ${chars.length} 名角色（${chars.map((c) => c.name).join('、')}）`,
      '空镜 characters 必须为空数组，设定图清场不画人');
  }
  if (seg?.isInsert === true && dur != null && dur < DETAIL_THRESHOLDS.insertMinSec) {
    issue(issues, 'transition_insert', 'warning', id, id,
      `空镜垫场仅 ${dur}s，快闪看不清`,
      '垫场至少 0.5s，或登记快闪复核');
  }
  if (GENERATED_TRANSITION_RE.test(cleanStr(seg?.videoPrompt) + ' ' + cleanStr(seg?.prompt))) {
    issue(issues, 'transition_insert', 'warning', id, id,
      '视频提示词里写了生成转场特效（淡入淡出/叠化/闪白）',
      '同场默认硬切；黑场/叠化交后期，不进生成提示词');
  }

  // action_relay 首尾余量
  for (const [key, label] of [['headMarginSec', '段首'], ['tailMarginSec', '段尾']]) {
    const m = num(seg?.[key]);
    if (m != null && m < DETAIL_THRESHOLDS.headTailMarginSec && seg?.endOnPeak !== true) {
      issue(issues, 'action_relay', 'warning', id, id,
        `${label}剪辑余量 ${m}s 小于 ${DETAIL_THRESHOLDS.headTailMarginSec}s`,
        '动作在段首 0.5s 后起、段尾前 0.5s 收；悬念卡点显式标 endOnPeak');
    }
  }
}

/** 相邻段检查：12 项跨段规则。 */
function checkPair(prev, curr, idx, opts, issues) {
  const from = segLabel(prev, idx);
  const to = segLabel(curr, idx + 1);
  const sameScene = sceneKey(prev) !== '' && sceneKey(prev) === sceneKey(curr);
  const sceneChanged = sceneKey(prev) !== '' && sceneKey(curr) !== '' && !sameScene;
  const transition = hasTransition(prev, curr);
  const prevChars = new Map(charsOf(prev).map((c) => [cleanStr(c.name), c]));
  const currChars = new Map(charsOf(curr).map((c) => [cleanStr(c.name), c]));
  const shared = [...currChars.keys()].filter((n) => prevChars.has(n));

  // 1 tail_frame_relay 集成：同场可用尾帧却没接 / 换场强行接
  const tailAvailable = prev?.tailFrame?.available === true || cleanStr(prev?.tailFrameRef) !== '';
  const relayUsed = cleanStr(curr?.firstFrameRef) === 'prev_tail_frame' || curr?.relayDecision === 'relay';
  if (sceneChanged && relayUsed) {
    issue(issues, 'tail_frame_relay', 'error', from, to,
      '换场却强行尾帧接力，上一场尾帧会污染新场',
      '换场断开接力，新场独立重写开场站位/轴线/光向');
  } else if (sameScene && tailAvailable && !relayUsed && curr?.relayDecision !== 'independent') {
    issue(issues, 'tail_frame_relay', 'warning', from, to,
      '同场上一段尾帧可用，下一段未接力也未声明独立生成',
      '尾帧作下一段首帧参考（近景/特写优先），或显式声明独立并说明');
  }

  // 2 axis_blocking：同场两人画面左右互换 = 跳轴（无越轴过程）
  if (sameScene && shared.length >= 2 && curr?.axisCrossing !== true && !transition) {
    const swapped = shared.filter((n) => {
      const a = cleanStr(prevChars.get(n).screenSide);
      const b = cleanStr(currChars.get(n).screenSide);
      return (a === 'left' && b === 'right') || (a === 'right' && b === 'left');
    });
    if (swapped.length >= 2) {
      issue(issues, 'axis_blocking', 'error', from, to,
        `${swapped.join('、')} 画面左右互换，机位跳过 180° 轴线且无越轴过程`,
        '插入中性机位/过轴跟移/建立镜头，或恢复原左右；轴线声明每镜原样粘贴');
    } else if (swapped.length === 1) {
      issue(issues, 'axis_blocking', 'warning', from, to,
        `${swapped[0]} 画面左右翻转，疑似跳轴或镜像`,
        '核对世界坐标：换机位重算画面左右，不暗改人物世界位置');
    }
  }
  if (sameScene && currChars.size >= 2 && !cleanStr(curr?.blocking) && !cleanStr(prev?.blocking)
      && [...currChars.values()].some((c) => !cleanStr(c.screenSide))) {
    issue(issues, 'axis_blocking', 'warning', from, to,
      '同场多人段缺站位声明（blocking / screenSide）',
      '补开场左/右/朝向/间距，首段继承 staging 走位');
  }

  // 3 prop_state
  const prevProps = new Map(propsOf(prev).map((p) => [cleanStr(p.name), p]));
  const currProps = new Map(propsOf(curr).map((p) => [cleanStr(p.name), p]));
  for (const [name, p0] of prevProps) {
    const p1 = currProps.get(name);
    if (!p1) {
      if (cleanStr(p0.holder) && sameScene && !hasChangeNote(curr)) {
        issue(issues, 'prop_state', 'error', from, to,
          `道具「${name}」上段在 ${p0.holder} 手中，本段凭空消失`,
          '写明放下/收起/遮挡暂时不可见，不许无过程消失');
      }
      continue;
    }
    if (p0.damaged === true && p1.damaged === false && !hasChangeNote(curr)) {
      issue(issues, 'prop_state', 'error', from, to,
        `道具「${name}」破损状态回退为完好（退化累积不许复原）`,
        '后续段显式保留裂口/缺失/污渍；修复须有剧情过程');
    }
    const h0 = cleanStr(p0.holder); const h1 = cleanStr(p1.holder);
    if (h0 && h1 && h0 !== h1 && !hasChangeNote(curr)) {
      issue(issues, 'prop_state', 'error', from, to,
        `道具「${name}」从 ${h0} 到 ${h1} 无递交过程`,
        '补递给/接过过渡，或改回原持有人');
    }
    if (h0 && h0 === h1 && cleanStr(p0.hand) && cleanStr(p1.hand)
        && cleanStr(p0.hand) !== cleanStr(p1.hand) && !hasChangeNote(curr)) {
      issue(issues, 'prop_state', 'warning', from, to,
        `道具「${name}」在 ${h0} 手中无过程换手（${p0.hand}→${p1.hand}）`,
        '补换手动作或保持同手');
    }
  }
  // 4 wardrobe_hair_makeup + 12 年龄/身份锁
  for (const name of shared) {
    const a = prevChars.get(name); const b = currChars.get(name);
    for (const [field, label] of [['wardrobe', '服装'], ['hair', '发型'], ['makeup', '妆容']]) {
      const va = cleanStr(a[field]); const vb = cleanStr(b[field]);
      if (va && vb && va !== vb && sameScene && !hasChangeNote(curr) && !transition) {
        issue(issues, 'wardrobe_hair_makeup', 'error', from, to,
          `${name} ${label}同场突变：「${va}」→「${vb}」，无换装过程`,
          '明显换装建独立造型卡并绑定；轻微变化写进分镜正文');
      }
    }
    if (cleanStr(a.scarSide) && cleanStr(b.scarSide) && cleanStr(a.scarSide) !== cleanStr(b.scarSide)) {
      issue(issues, 'wardrobe_hair_makeup', 'error', from, to,
        `${name} 伤处/分缝左右镜像翻转（${a.scarSide}→${b.scarSide}）`,
        '区分人物自身左右与画面左右，反打不机械水平翻转');
    }
    const ageA = cleanStr(a.ageBand); const ageB = cleanStr(b.ageBand);
    if (ageA && ageB && ageA !== ageB && !transition) {
      issue(issues, 'identity_age_qc', 'error', from, to,
        `${name} 年龄段漂移：「${ageA}」→「${ageB}」`,
        '年龄段+身高体型+发型服装硬锁定随每段展开；跨龄建独立变体');
    }
    const lockA = cleanStr(a.identityLock); const lockB = cleanStr(b.identityLock);
    if (lockA && lockB && lockA !== lockB) {
      issue(issues, 'identity_age_qc', 'warning', from, to,
        `${name} 身份锁文本跨段被同义改写`,
        '身份锁/外观常量逐字复用母本，不换同义词与参考图竞争');
    }
  }

  // 5 lighting_color_time
  const l0 = prev?.lighting || {}; const l1 = curr?.lighting || {};
  if (sameScene && cleanStr(l0.landmark) && cleanStr(l1.landmark)
      && cleanStr(l0.landmark) !== cleanStr(l1.landmark) && !hasChangeNote(curr)) {
    issue(issues, 'lighting_color_time', 'error', from, to,
      `同场主光地标从「${l0.landmark}」挪到「${l1.landmark}」`,
      '单场单光向：主光绑定同一物理地标，反打按地标重算受光侧');
  }
  const k0 = num(l0.colorTempK); const k1 = num(l1.colorTempK);
  if (sameScene && k0 != null && k1 != null && Math.abs(k1 - k0) > DETAIL_THRESHOLDS.colorTempWarnK) {
    const sev = Math.abs(k1 - k0) > DETAIL_THRESHOLDS.colorTempErrorK ? 'error' : 'warning';
    issue(issues, 'lighting_color_time', sev, from, to,
      `同场色温跳变 ${k0}K→${k1}K（差 ${Math.abs(k1 - k0)}K）`,
      '色温写数字 K 并跨段继承上段末态受光，不重置回中性光');
  }
  const t0 = cleanStr(prev?.timeOfDay); const t1 = cleanStr(curr?.timeOfDay);
  if (t0 && t1 && t0 !== t1 && sameScene && !transition) {
    issue(issues, 'lighting_color_time', 'error', from, to,
      `同时段跳变「${t0}」→「${t1}」无转场标记`,
      '换时段拆新段并重绑场景资产（日/黄昏/夜独立建档）');
  }

  // 6 shot_scale：跨段衔接三选一（主体同 + 景别差<2 + 角度差<90 = 跳切感）
  const r0 = shotScaleRank(prev); const r1 = shotScaleRank(curr);
  const ang0 = num(prev?.angleDeg); const ang1 = num(curr?.angleDeg);
  if (!sceneChanged && !transition && r0 != null && r1 != null
      && Math.abs(r1 - r0) < DETAIL_THRESHOLDS.shotScaleMinDiff
      && cleanStr(prev?.subjectType) && cleanStr(prev?.subjectType) === cleanStr(curr?.subjectType)
      && (ang0 == null || ang1 == null || Math.abs(ang1 - ang0) < DETAIL_THRESHOLDS.angleMinDiffDeg)) {
    issue(issues, 'shot_scale', 'error', from, to,
      '相邻段主体相同、景别差 <2 档、角度差 <90°，硬切跳帧感',
      '三选一拉开差异：换主体 / 景别差 ≥2 档 / 角度差 ≥90°');
  }

  // 7 eyeline：对切左右对应
  if (sameScene && shared.length >= 1) {
    for (const name of shared) {
      const b = currChars.get(name);
      const side = cleanStr(b.screenSide); const eye = cleanStr(b.eyeline);
      if ((side === 'left' && eye === 'left') || (side === 'right' && eye === 'right')) {
        const others = [...currChars.keys()].filter((n) => n !== name);
        if (others.length > 0 && b.eyelineTarget !== 'offscreen') {
          issue(issues, 'eyeline', 'error', from, to,
            `${name} 在画面${side === 'left' ? '左' : '右'}却向${eye === 'left' ? '左' : '右'}看，视线与对手错开`,
            '对切维持左右互补：左置向右看、右置向左看；看画外须显式标注');
        }
      }
    }
    const speakers = Array.isArray(curr?.dialogueSpeakers) ? curr.dialogueSpeakers : [];
    for (const name of speakers) {
      const c = currChars.get(cleanStr(name));
      if (c && !cleanStr(c.eyeline)) {
        issue(issues, 'eyeline', 'warning', to, to,
          `说话人 ${name} 缺 eyeline 声明`,
          '逐镜补 eyeline（对方面部/手中之物/闭眼），躯干朝向与视线分开写');
      }
    }
  }

  // 8 action_relay：跨段禁硬接未完成动作
  const phase0 = cleanStr(prev?.action?.phase);
  if (phase0 === 'unfinished' && sameScene && curr?.actionRelay !== 'same_segment') {
    issue(issues, 'action_relay', 'error', from, to,
      '上一段动作未完成（尤其手部）却跨独立生成段硬接',
      'match-on-action 留在同一段内；跨段前段收在稳定结果态，下段从该态开始');
  }
  const act0 = cleanStr(prev?.action?.state); const act1 = cleanStr(curr?.action?.state);
  if (act0 && act1 && act0 !== act1 && sameScene && curr?.action?.reset === true && !hasChangeNote(curr)) {
    issue(issues, 'action_relay', 'warning', from, to,
      `动作状态无过渡重置：「${act0}」→「${act1}」`,
      '逐刀核对动作状态链，遮挡/裁切写明暂时不可见而非消失');
  }

  // 9 audio_room_bgm 跨段：同场声场/混响突变
  const a0 = prev?.audio || {}; const a1 = curr?.audio || {};
  if (sameScene && cleanStr(a0.roomProfile) && cleanStr(a1.roomProfile)
      && cleanStr(a0.roomProfile) !== cleanStr(a1.roomProfile) && !transition) {
    issue(issues, 'audio_room_bgm', 'warning', from, to,
      `同场声场突变：「${a0.roomProfile}」→「${a1.roomProfile}」`,
      '声场三选一（隔门/贴麦无房间感/大空间短回响）同场保持，底噪具象化不断档');
  }
  if (sameScene && cleanStr(a0.reverb) && cleanStr(a1.reverb)
      && cleanStr(a0.reverb) !== cleanStr(a1.reverb) && !transition) {
    issue(issues, 'audio_room_bgm', 'warning', from, to,
      `同场混响突变：「${a0.reverb}」→「${a1.reverb}」`,
      '参考音频不得控制房间混响/话筒远近；同场混响保持一致');
  }

  // 11 transition_insert：换场无转场/空镜/声桥
  if (sceneChanged && !transition && curr?.isInsert !== true) {
    issue(issues, 'transition_insert', 'warning', from, to,
      `换场「${sceneKey(prev)}」→「${sceneKey(curr)}」无转场、空镜或声桥`,
      '补新场建立空镜或 0.5–1s 场头/声桥；不机械硬加 2–3s 空镜凑时长');
  }
  if (sameScene && curr?.isInsert === true) {
    const d = num(curr?.durationSec);
    if (d != null && d >= 2 && d <= 3 && curr?.insertConfirmed !== true) {
      issue(issues, 'transition_insert', 'warning', from, to,
        `同场机械插入 ${d}s 空镜垫时长且未确认`,
        '新增连接空镜标「拟增补过渡」待确认，或删掉直接硬切');
    }
  }
}

/**
 * 主入口：校验整集分段的 12 项细节连续性。
 * @returns {{ok, errorCount, warningCount, checkedSegments, checkedPairs,
 *            byCategory, issues}}
 */
export function validateManjuDetails(segments = [], opts = {}) {
  const segs = Array.isArray(segments) ? segments.filter((s) => s && typeof s === 'object') : [];
  const issues = [];
  segs.forEach((seg, i) => checkSingle(seg, i, opts, issues));
  for (let i = 0; i + 1 < segs.length; i += 1) checkPair(segs[i], segs[i + 1], i, opts, issues);

  // 景别节奏：连续同景别 >= 3
  let runRank = null; let runLen = 0; let runStart = 0;
  segs.forEach((seg, i) => {
    const r = shotScaleRank(seg);
    if (r != null && r === runRank) { runLen += 1; } else { runRank = r; runLen = r == null ? 0 : 1; runStart = i; }
    if (runLen === DETAIL_THRESHOLDS.sameScaleRunWarn && seg?.sameScaleIntentional !== true) {
      issue(issues, 'shot_scale', 'warning', segLabel(segs[runStart], runStart), segLabel(seg, i),
        `连续 ${runLen} 段同一景别，节奏均匀病`,
        '景别深浅交替；有意同构图叙事显式标 sameScaleIntentional');
    }
  });

  const byCategory = {};
  for (const cat of DETAIL_CATEGORIES) byCategory[cat] = { error: 0, warning: 0 };
  let errorCount = 0; let warningCount = 0;
  for (const it of issues) {
    byCategory[it.category][it.severity] += 1;
    if (it.severity === 'error') errorCount += 1; else warningCount += 1;
  }
  return Object.freeze({
    schemaVersion: MANJU_DETAIL_SCHEMA_VERSION,
    ok: errorCount === 0,
    errorCount,
    warningCount,
    checkedSegments: segs.length,
    checkedPairs: Math.max(0, segs.length - 1),
    byCategory: Object.freeze(byCategory),
    issues: Object.freeze(issues),
  });
}

export function formatManjuDetailReport(result) {
  if (!result || typeof result !== 'object') return '无校验结果';
  const lines = [
    `漫剧细节校验：${result.checkedSegments} 段 / ${result.checkedPairs} 对相邻段，error ${result.errorCount}，warning ${result.warningCount}`,
  ];
  for (const cat of DETAIL_CATEGORIES) {
    const c = result.byCategory?.[cat];
    if (c && (c.error || c.warning)) {
      lines.push(`- ${DETAIL_CATEGORY_LABELS[cat]}：error ${c.error} / warning ${c.warning}`);
    }
  }
  for (const it of result.issues || []) {
    lines.push(`[${it.severity}] ${it.categoryLabel} ${it.fromSegmentId}→${it.toSegmentId}：${it.message}（修复：${it.suggestion}）`);
  }
  if (!result.issues?.length) lines.push('12 项细节全部通过。');
  return lines.join('\n');
}
