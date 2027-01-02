/**
 * Script rehearsal causal gate.
 *
 * Deterministic, dependency-free checks run before any generation spend:
 * four-phase beat sheet, single-episode capacity, foreshadowing chains,
 * cause-before-effect references, prop introduction / destroyed-prop reuse,
 * and premature knowledge use.
 *
 * Props and motifs are entirely project-config driven: this module ships no
 * built-in prop or motif names. A project declares them (with aliases and,
 * optionally, its own marker words) and the gate tracks their lifecycle
 * across shots. Explicit per-shot declarations always work even with no
 * lexicon configured.
 *
 * Shot shape (all fields optional except id):
 *   { id, phase, durationSec, location, action, text, dialogue,
 *     causal: { causeFrom, propsIntroduced, propsUsed, destroysProps,
 *               repairsProps, learns, usesKnowledge, foreshadows, paysOff },
 *     ...same causal fields may also sit at shot top level }
 *
 * Project config shape:
 *   { props:  [{ id, name, aliases, introduceMarkers, useMarkers,
 *                destroyMarkers, repairMarkers, callbackMarkers }],
 *     motifs: [{ id, name, aliases, setupMarkers, payoffMarkers, required }],
 *     knowledge: [{ id, label, aliases, revealedAtShotId, knownByInitially }],
 *     lexicon: { introduceMarkers, useMarkers, destroyMarkers,
 *                repairMarkers, callbackMarkers, flashbackMarkers } }
 */

export const CAUSAL_GATE_SCHEMA = 'causal-gate/v1';

export const BEAT_PHASES = Object.freeze([
  Object.freeze({ id: 'equilibrium', label: '日常平衡', aliases: Object.freeze(['setup', 'setup_equilibrium', 'opening', '铺垫', '日常', '平衡']) }),
  Object.freeze({ id: 'inciting', label: '冲突触发', aliases: Object.freeze(['inciting_conflict', 'trigger', '导火索', '触发', '冲突']) }),
  Object.freeze({ id: 'escalation', label: '升级交锋', aliases: Object.freeze(['escalation_clash', 'clash', 'confrontation', '升级', '交锋', '高潮']) }),
  Object.freeze({ id: 'aftermath', label: '代价余波', aliases: Object.freeze(['cost_and_aftermath', 'resolution', 'ending', '余波', '代价', '收束']) }),
]);

export const CAUSAL_ISSUE_CODES = Object.freeze({
  EMPTY_SCRIPT: 'EMPTY_SCRIPT',
  MISSING_BEAT_PHASE: 'MISSING_BEAT_PHASE',
  THIN_BEAT_PHASE: 'THIN_BEAT_PHASE',
  INCOMPLETE_BEAT_PHASE: 'INCOMPLETE_BEAT_PHASE',
  BEAT_PHASE_ORDER: 'BEAT_PHASE_ORDER',
  BEAT_PHASE_UNKNOWN_SHOT: 'BEAT_PHASE_UNKNOWN_SHOT',
  BEAT_PHASE_DUPLICATE_SHOT: 'BEAT_PHASE_DUPLICATE_SHOT',
  EPISODE_CAPACITY_OVERLOAD: 'EPISODE_CAPACITY_OVERLOAD',
  EPISODE_CAPACITY_UNDERFILL: 'EPISODE_CAPACITY_UNDERFILL',
  FORESHADOWING_ORPHAN_PAYOFF: 'FORESHADOWING_ORPHAN_PAYOFF',
  FORESHADOWING_UNPAID: 'FORESHADOWING_UNPAID',
  FORESHADOWING_ORDER: 'FORESHADOWING_ORDER',
  FORESHADOWING_UNKNOWN_SHOT: 'FORESHADOWING_UNKNOWN_SHOT',
  MOTIF_UNPAID: 'MOTIF_UNPAID',
  CAUSE_MISSING: 'CAUSE_MISSING',
  CAUSE_AFTER_EFFECT: 'CAUSE_AFTER_EFFECT',
  EFFECT_WITHOUT_CAUSE: 'EFFECT_WITHOUT_CAUSE',
  PROP_UNINTRODUCED: 'PROP_UNINTRODUCED',
  PROP_DESTROYED_REUSE: 'PROP_DESTROYED_REUSE',
  KNOWLEDGE_PREMATURE: 'KNOWLEDGE_PREMATURE',
});

const PHASE_BY_ALIAS = new Map();
for (const phase of BEAT_PHASES) {
  PHASE_BY_ALIAS.set(phase.id, phase.id);
  for (const alias of phase.aliases) PHASE_BY_ALIAS.set(alias, phase.id);
}
const PHASE_ORDER = new Map(BEAT_PHASES.map((p, i) => [p.id, i]));

// Generic lifecycle verbs only; which objects they apply to comes from the
// project config. Projects may replace any list wholesale via config.lexicon.
export const DEFAULT_CAUSAL_LEXICON = Object.freeze({
  introduceMarkers: Object.freeze(['取出', '拿出', '掏出', '递给', '塞给', '交给', '亮出', '发现', '捡起', '收到']),
  useMarkers: Object.freeze(['使用', '挥动', '举起', '握紧', '打开', '启动', '对准', '指向', '操作']),
  callbackMarkers: Object.freeze(['还给', '归还', '物归原主', '正是那件', '就是那件', '当初那件']),
  destroyMarkers: Object.freeze(['碎裂', '断裂', '折断', '烧毁', '损毁', '毁掉', '砸碎', '崩断']),
  repairMarkers: Object.freeze(['修复', '修好', '重新铸造', '换上新的', '补好']),
  flashbackMarkers: Object.freeze(['闪回', '回忆', '回想']),
});

function cleanStr(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function toList(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return v.split(/[，,、；;/]+/).map((s) => s.trim()).filter(Boolean);
  return [v];
}

function strList(v) {
  return toList(v).map(cleanStr).filter(Boolean);
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeBeatPhase(raw) {
  const key = cleanStr(raw).toLowerCase();
  return PHASE_BY_ALIAS.get(key) || PHASE_BY_ALIAS.get(cleanStr(raw)) || '';
}

function normalizeNamedItems(items, extraFields) {
  const out = [];
  for (const item of toList(items)) {
    if (!item || typeof item !== 'object') continue;
    const id = cleanStr(item.id || item.name || item.label);
    if (!id) continue;
    const entry = {
      id,
      name: cleanStr(item.name || item.label || id),
      aliases: [...new Set([id, cleanStr(item.name), cleanStr(item.label), ...strList(item.aliases)].filter(Boolean))],
      required: item.required !== false,
    };
    for (const field of extraFields) entry[field] = strList(item[field]);
    out.push(entry);
  }
  return out;
}

/** Normalize project config; unknown shapes degrade to empty lists. */
export function normalizeCausalConfig(config = {}) {
  const cfg = config && typeof config === 'object' ? config : {};
  const lexiconIn = cfg.lexicon && typeof cfg.lexicon === 'object' ? cfg.lexicon : {};
  const lexicon = {};
  for (const key of Object.keys(DEFAULT_CAUSAL_LEXICON)) {
    lexicon[key] = Array.isArray(lexiconIn[key]) ? strList(lexiconIn[key]) : [...DEFAULT_CAUSAL_LEXICON[key]];
  }
  return {
    props: normalizeNamedItems(cfg.props, ['introduceMarkers', 'useMarkers', 'destroyMarkers', 'repairMarkers', 'callbackMarkers']),
    motifs: normalizeNamedItems(cfg.motifs, ['setupMarkers', 'payoffMarkers']),
    knowledge: toList(cfg.knowledge)
      .filter((k) => k && typeof k === 'object' && cleanStr(k.id || k.label || k.name))
      .map((k) => ({
        id: cleanStr(k.id || k.label || k.name),
        label: cleanStr(k.label || k.name || k.id),
        aliases: [...new Set([cleanStr(k.id), cleanStr(k.label), cleanStr(k.name), ...strList(k.aliases)].filter(Boolean))],
        revealedAtShotId: cleanStr(k.revealedAtShotId || k.revealShotId),
        knownByInitially: strList(k.knownByInitially),
      })),
    lexicon,
  };
}

function shotCausal(shot) {
  const nested = shot?.causal && typeof shot.causal === 'object' ? shot.causal : {};
  const pick = (...keys) => {
    for (const key of keys) {
      if (nested[key] !== undefined) return nested[key];
      if (shot?.[key] !== undefined) return shot[key];
    }
    return undefined;
  };
  return {
    causeFrom: strList(pick('causeFrom', 'causedBy', 'requires', 'prerequisites')),
    isEffect: Boolean(pick('isEffect', 'effect')),
    propsIntroduced: strList(pick('propsIntroduced', 'introducesProps', 'introduces')),
    propsUsed: strList(pick('propsUsed', 'usesProps', 'uses')),
    destroysProps: strList(pick('destroysProps', 'destroys')),
    repairsProps: strList(pick('repairsProps', 'repairs')),
    learns: toList(pick('learns', 'learnsFacts')),
    usesKnowledge: toList(pick('usesKnowledge', 'knows', 'actsOnKnowledge')),
    foreshadows: strList(pick('foreshadows', 'setsUp')),
    paysOff: strList(pick('paysOff', 'payoffs', 'resolves')),
    flashback: Boolean(pick('flashback', 'isFlashback')),
  };
}

function normalizeShots(input) {
  const raw = Array.isArray(input)
    ? input
    : (input?.shots || input?.scenes || input?.beats || input?.episode?.shots || []);
  return (Array.isArray(raw) ? raw : []).map((shot, index) => {
    const s = shot && typeof shot === 'object' ? shot : {};
    const dialogueText = toList(s.dialogueLines || s.dialogues)
      .map((d) => (typeof d === 'string' ? d : cleanStr(d?.text || d?.dialogue || d?.line)))
      .filter(Boolean)
      .join(' ');
    const speaker = cleanStr(s.speaker)
      || cleanStr(toList(s.dialogueLines || s.dialogues).find((d) => d && typeof d === 'object')?.speaker);
    return {
      raw: s,
      index,
      id: cleanStr(s.id || s.shotId || s.sceneId) || `shot-${index + 1}`,
      phase: normalizeBeatPhase(s.phase || s.beatPhase || s.act || s.causal?.phase),
      durationSec: num(s.durationSec ?? s.duration, 0),
      location: cleanStr(s.location || s.zone || s.sceneContext?.location),
      speaker,
      actionText: [cleanStr(s.action), cleanStr(s.visualAction), cleanStr(s.text), cleanStr(s.description)].filter(Boolean).join(' '),
      spokenText: [cleanStr(s.dialogue), dialogueText, cleanStr(s.narration)].filter(Boolean).join(' '),
      causal: shotCausal(s),
    };
  });
}

function parseKnowledgeClaims(rawClaims, fallbackActor) {
  const claims = [];
  for (const raw of toList(rawClaims)) {
    if (raw && typeof raw === 'object') {
      const fact = cleanStr(raw.fact || raw.id || raw.label || raw.knowledge);
      if (fact) claims.push({ actor: cleanStr(raw.actor || raw.character || raw.who) || fallbackActor, fact });
    } else {
      const text = cleanStr(raw);
      if (!text) continue;
      const sep = text.indexOf(':') >= 0 ? ':' : (text.indexOf('：') >= 0 ? '：' : '');
      if (sep) {
        const [actor, ...rest] = text.split(sep);
        claims.push({ actor: cleanStr(actor) || fallbackActor, fact: cleanStr(rest.join(sep)) });
      } else {
        claims.push({ actor: fallbackActor, fact: text });
      }
    }
  }
  return claims.filter((c) => c.fact);
}

function mentionsAny(text, terms) {
  return terms.some((term) => term && text.includes(term));
}

/**
 * Build the causal graph (nodes + typed edges) without judging it.
 * Useful for visualization and for downstream bridge-shot planning.
 */
export function buildCausalGraph(input = {}, options = {}) {
  const config = normalizeCausalConfig(options.config || input?.projectConfig || input?.config || {});
  const shots = normalizeShots(input);
  const nodes = [];
  const edges = [];
  const seenNode = new Set();
  const addNode = (id, kind, label) => {
    const key = `${kind}:${id}`;
    if (seenNode.has(key)) return;
    seenNode.add(key);
    nodes.push({ id, kind, label: label || id });
  };
  for (const shot of shots) {
    addNode(shot.id, 'shot', shot.id);
    for (const ref of shot.causal.causeFrom) edges.push({ from: ref, to: shot.id, kind: 'cause' });
    for (const p of shot.causal.propsIntroduced) { addNode(p, 'prop', p); edges.push({ from: shot.id, to: p, kind: 'introduces' }); }
    for (const p of shot.causal.propsUsed) { addNode(p, 'prop', p); edges.push({ from: p, to: shot.id, kind: 'used_in' }); }
    for (const p of shot.causal.destroysProps) { addNode(p, 'prop', p); edges.push({ from: shot.id, to: p, kind: 'destroys' }); }
    for (const c of parseKnowledgeClaims(shot.causal.learns, shot.speaker || '*')) {
      addNode(c.fact, 'fact', c.fact);
      edges.push({ from: shot.id, to: c.fact, kind: 'reveals_to', actor: c.actor });
    }
    for (const c of parseKnowledgeClaims(shot.causal.usesKnowledge, shot.speaker || '*')) {
      addNode(c.fact, 'fact', c.fact);
      edges.push({ from: c.fact, to: shot.id, kind: 'acted_on_in', actor: c.actor });
    }
    for (const f of shot.causal.foreshadows) { addNode(f, 'foreshadowing', f); edges.push({ from: shot.id, to: f, kind: 'sets_up' }); }
    for (const f of shot.causal.paysOff) { addNode(f, 'foreshadowing', f); edges.push({ from: f, to: shot.id, kind: 'paid_off_in' }); }
  }
  for (const prop of config.props) addNode(prop.id, 'prop', prop.name);
  for (const motif of config.motifs) addNode(motif.id, 'motif', motif.name);
  return { schema: CAUSAL_GATE_SCHEMA, nodes, edges };
}

function collectBeatSheet(input, shots, issue) {
  const sheet = input?.beatSheet || input?.episode?.beatSheet || null;
  const phases = new Map(BEAT_PHASES.map((p) => [p.id, { id: p.id, label: p.label, shotIds: [], meta: {} }]));
  const shotIndex = new Map(shots.map((s) => [s.id, s.index]));
  const assigned = new Map();

  if (sheet && typeof sheet === 'object') {
    for (const [rawKey, value] of Object.entries(sheet)) {
      const phaseId = normalizeBeatPhase(rawKey);
      if (!phaseId || !value || typeof value !== 'object') continue;
      const entry = phases.get(phaseId);
      entry.meta = {
        objective: cleanStr(value.objective || value.goal),
        obstacle: cleanStr(value.obstacle || value.conflict),
        visualProof: cleanStr(value.visualProof || value.visual_proof || value.proof),
      };
      for (const ref of strList(value.shots || value.shotIds)) {
        if (!shotIndex.has(ref)) {
          issue(CAUSAL_ISSUE_CODES.BEAT_PHASE_UNKNOWN_SHOT, 'error', ref, null,
            `节拍表阶段「${entry.label}」引用了不存在的镜头 ${ref}`, '修正镜头 id，或先补上该镜头。');
          continue;
        }
        if (assigned.has(ref) && assigned.get(ref) !== phaseId) {
          issue(CAUSAL_ISSUE_CODES.BEAT_PHASE_DUPLICATE_SHOT, 'error', ref, shotIndex.get(ref),
            `镜头 ${ref} 同时被分到两个节拍阶段`, '一个镜头只归属一个阶段，跨阶段镜头拆成两镜。');
          continue;
        }
        assigned.set(ref, phaseId);
        if (!entry.shotIds.includes(ref)) entry.shotIds.push(ref);
      }
    }
  }
  // Shot-level phase tags fill any phase the sheet did not cover.
  for (const shot of shots) {
    if (!shot.phase) continue;
    const entry = phases.get(shot.phase);
    if (!entry.shotIds.includes(shot.id)) entry.shotIds.push(shot.id);
    if (!assigned.has(shot.id)) assigned.set(shot.id, shot.phase);
  }
  return { phases, assigned, hasSheet: Boolean(sheet) };
}

/**
 * Run the full causal gate.
 * @returns {{schema, ok, blocked, errors, warnings, issues, metrics, phases, graph}}
 */
export function evaluateCausalGate(input = {}, options = {}) {
  const config = normalizeCausalConfig(options.config || input?.projectConfig || input?.config || {});
  const shots = normalizeShots(input);
  const issues = [];
  const issue = (code, severity, shotId, index, message, suggestion, details = {}) => {
    issues.push({ code, severity, shotId: shotId || null, index: index ?? null, message, suggestion, ...details });
  };

  if (shots.length === 0) {
    issue(CAUSAL_ISSUE_CODES.EMPTY_SCRIPT, 'error', null, null,
      '剧本预演输入为空，没有任何镜头', '至少提供一集完整镜头序列再跑因果门禁。');
  }

  const shotIndex = new Map(shots.map((s) => [s.id, s.index]));
  const totalDurationSec = shots.reduce((sum, s) => sum + (s.durationSec || 0), 0);

  // ---- 1) Four-phase beat sheet -------------------------------------------
  const { phases, assigned, hasSheet } = collectBeatSheet(input, shots, issue);
  const format = cleanStr(input?.format || input?.episode?.format || input?.dramaFormat).toLowerCase();
  const requireBeatSheet = options.requireBeatSheet
    ?? input?.requireBeatSheet
    ?? (hasSheet || ['full_episode', 'long', 'episode'].includes(format) || shots.length >= 8);
  const minShotsPerPhase = Math.max(1, num(options.minShotsPerPhase ?? input?.minShotsPerPhase, 2));

  if (requireBeatSheet && shots.length > 0) {
    for (const phase of BEAT_PHASES) {
      const entry = phases.get(phase.id);
      if (entry.shotIds.length === 0) {
        issue(CAUSAL_ISSUE_CODES.MISSING_BEAT_PHASE, 'error', null, null,
          `节拍表缺少「${phase.label}」阶段`, `补齐 ${phase.id} 阶段的镜头与 objective/obstacle/visualProof。`, { phase: phase.id });
        continue;
      }
      if (entry.shotIds.length < minShotsPerPhase) {
        issue(CAUSAL_ISSUE_CODES.THIN_BEAT_PHASE, 'error', entry.shotIds[0], shotIndex.get(entry.shotIds[0]),
          `「${phase.label}」阶段只有 ${entry.shotIds.length} 镜（< ${minShotsPerPhase}），演不透局部因果`,
          '把该阶段扩展到能看清目标、阻碍与结果的镜数。', { phase: phase.id });
      }
      if (hasSheet) {
        for (const field of ['objective', 'obstacle', 'visualProof']) {
          if (!entry.meta[field]) {
            issue(CAUSAL_ISSUE_CODES.INCOMPLETE_BEAT_PHASE, 'error', entry.shotIds[0], shotIndex.get(entry.shotIds[0]),
              `「${phase.label}」阶段缺少 ${field} 说明`, `写清该阶段的 ${field}，让预演能核对是否演出来。`,
              { phase: phase.id, field });
          }
        }
      }
    }
    // Phases must advance in order; a later phase may not precede an earlier one.
    let furthest = -1;
    for (const shot of shots) {
      const phaseId = assigned.get(shot.id) || shot.phase;
      if (!phaseId) continue;
      const order = PHASE_ORDER.get(phaseId);
      if (order < furthest) {
        issue(CAUSAL_ISSUE_CODES.BEAT_PHASE_ORDER, 'error', shot.id, shot.index,
          `镜头 ${shot.id} 属于「${phases.get(phaseId).label}」，却排在更靠后的阶段之后`,
          '按平衡→触发→升级→余波的顺序重排，或修正阶段归属。', { phase: phaseId });
      } else {
        furthest = order;
      }
    }
  }

  // ---- 2) Single-episode capacity -----------------------------------------
  const capacity = { ...(input?.capacity || {}), ...(options.capacity || {}) };
  const locations = [];
  let zoneTransitions = 0;
  let prevLocation = '';
  for (const shot of shots) {
    if (!shot.location) continue;
    if (!locations.includes(shot.location)) locations.push(shot.location);
    if (prevLocation && shot.location !== prevLocation) zoneTransitions += 1;
    prevLocation = shot.location;
  }
  const avgShotsPerLocation = locations.length ? shots.length / locations.length : shots.length;
  const cap = (key, fallback) => num(capacity[key], fallback);
  const overloadReasons = [];
  if (shots.length > cap('maxShots', Infinity)) overloadReasons.push(`镜数 ${shots.length} 超过上限 ${capacity.maxShots}`);
  if (totalDurationSec > cap('maxDurationSec', Infinity)) overloadReasons.push(`总时长 ${totalDurationSec.toFixed(1)}s 超过上限 ${capacity.maxDurationSec}s`);
  if (locations.length > cap('maxLocations', Infinity)) overloadReasons.push(`场景数 ${locations.length} 超过上限 ${capacity.maxLocations}`);
  if (zoneTransitions > cap('maxLocationTransitions', Infinity)) overloadReasons.push(`跨场景跳切 ${zoneTransitions} 次超过上限 ${capacity.maxLocationTransitions}`);
  // Default pacing rule for a short single episode: too many places, each
  // visited too briefly, reads as a trailer rather than one told event.
  if (capacity.maxLocations === undefined && shots.length >= 15 && totalDurationSec > 0 && totalDurationSec <= 240) {
    if (locations.length > 4) overloadReasons.push(`短集塞了 ${locations.length} 个场景`);
    else if (locations.length >= 3 && avgShotsPerLocation < 6) overloadReasons.push(`平均每场景仅 ${avgShotsPerLocation.toFixed(1)} 镜`);
    if (zoneTransitions > Math.max(4, Math.floor(shots.length / 6))) overloadReasons.push(`跨场景跳切 ${zoneTransitions} 次过密`);
  }
  if (overloadReasons.length > 0) {
    issue(CAUSAL_ISSUE_CODES.EPISODE_CAPACITY_OVERLOAD, 'error', null, null,
      `单集容量超载：${overloadReasons.join('；')}`,
      '拆成多集，或砍到一个核心事件、少数连续场景讲透。',
      { locations, zoneTransitions });
  }
  const targetDurationSec = num(options.targetDurationSec ?? input?.targetDurationSec ?? capacity.targetDurationSec, 0);
  if (targetDurationSec > 0 && totalDurationSec > 0) {
    const ratio = totalDurationSec / targetDurationSec;
    if (ratio < num(capacity.minFillRatio, 0.7)) {
      issue(CAUSAL_ISSUE_CODES.EPISODE_CAPACITY_UNDERFILL, 'error', null, null,
        `单集时长 ${totalDurationSec.toFixed(1)}s 只有目标 ${targetDurationSec}s 的 ${(ratio * 100).toFixed(0)}%，像预告碎剪`,
        '补铺垫、交锋与余波镜，把事件演透再出片。');
    } else if (ratio > num(capacity.maxFillRatio, 1.2)) {
      issue(CAUSAL_ISSUE_CODES.EPISODE_CAPACITY_OVERLOAD, 'error', null, null,
        `单集时长 ${totalDurationSec.toFixed(1)}s 超出目标 ${targetDurationSec}s 的 ${(ratio * 100).toFixed(0)}%`,
        '拆集或删减支线，不要靠加速剪辑硬塞。');
    }
  }

  // ---- 3) Cause-before-effect, props, knowledge (single forward pass) -----
  const propByAlias = new Map();
  for (const prop of config.props) for (const alias of prop.aliases) propByAlias.set(alias, prop);
  const resolvePropId = (raw) => propByAlias.get(cleanStr(raw))?.id || cleanStr(raw);

  const seenProps = new Set();
  const destroyedProps = new Map(); // propId -> shotId
  const knownFacts = new Set(); // `${actor}::${fact}`
  for (const fact of config.knowledge) {
    for (const actor of fact.knownByInitially) knownFacts.add(`${actor}::${fact.id}`);
  }
  const factByAlias = new Map();
  for (const fact of config.knowledge) for (const alias of fact.aliases) factByAlias.set(alias, fact.id);
  const resolveFactId = (raw) => factByAlias.get(cleanStr(raw)) || cleanStr(raw);

  const foreshadowSetups = new Map(); // id -> [{shotId,index}]
  const foreshadowPayoffs = new Map();
  const recordChain = (map, id, shot) => {
    if (!map.has(id)) map.set(id, []);
    map.get(id).push({ shotId: shot.id, index: shot.index });
  };

  for (const shot of shots) {
    const c = shot.causal;
    const fullText = `${shot.actionText} ${shot.spokenText}`;
    const isFlashback = c.flashback || mentionsAny(fullText, config.lexicon.flashbackMarkers);

    for (const ref of c.causeFrom) {
      if (ref === 'opening' || ref === '开场') continue;
      if (!shotIndex.has(ref)) {
        issue(CAUSAL_ISSUE_CODES.CAUSE_MISSING, 'error', shot.id, shot.index,
          `镜头 ${shot.id} 声明的前因 ${ref} 不存在`, '改为引用已发生的前置镜头，或先补因果桥镜头。', { causeFrom: ref });
      } else if (shotIndex.get(ref) >= shot.index) {
        issue(CAUSAL_ISSUE_CODES.CAUSE_AFTER_EFFECT, 'error', shot.id, shot.index,
          `镜头 ${shot.id} 的前因 ${ref} 排在它之后（或就是它自己），违反先因后果`,
          '把前因镜头前移，或改引更早的镜头。', { causeFrom: ref });
      }
    }
    if (c.isEffect && c.causeFrom.length === 0 && shot.index > 0) {
      issue(CAUSAL_ISSUE_CODES.EFFECT_WITHOUT_CAUSE, 'error', shot.id, shot.index,
        `镜头 ${shot.id} 标记为结果/回收拍，却没有声明任何前因`, '补 causeFrom 指向触发它的前置镜头。');
    }

    // Text-detected prop events from project config.
    const introducedHere = new Set(c.propsIntroduced.map(resolvePropId));
    const usedHere = new Set(c.propsUsed.map(resolvePropId));
    const destroyedHere = new Set(c.destroysProps.map(resolvePropId));
    const repairedHere = new Set(c.repairsProps.map(resolvePropId));
    for (const prop of config.props) {
      if (!mentionsAny(fullText, prop.aliases)) continue;
      const introMarkers = prop.introduceMarkers.length ? prop.introduceMarkers : config.lexicon.introduceMarkers;
      const useMarkers = prop.useMarkers.length ? prop.useMarkers : config.lexicon.useMarkers;
      const callbackMarkers = prop.callbackMarkers.length ? prop.callbackMarkers : config.lexicon.callbackMarkers;
      const destroyMarkers = prop.destroyMarkers.length ? prop.destroyMarkers : config.lexicon.destroyMarkers;
      const repairMarkers = prop.repairMarkers.length ? prop.repairMarkers : config.lexicon.repairMarkers;
      if (mentionsAny(shot.actionText, introMarkers)) introducedHere.add(prop.id);
      if (mentionsAny(fullText, useMarkers) || mentionsAny(fullText, callbackMarkers)) usedHere.add(prop.id);
      if (mentionsAny(shot.actionText, destroyMarkers)) destroyedHere.add(prop.id);
      if (mentionsAny(shot.actionText, repairMarkers)) repairedHere.add(prop.id);
    }

    for (const propId of repairedHere) destroyedProps.delete(propId);
    for (const propId of usedHere) {
      if (isFlashback) continue;
      if (destroyedProps.has(propId) && !introducedHere.has(propId) && !repairedHere.has(propId)) {
        issue(CAUSAL_ISSUE_CODES.PROP_DESTROYED_REUSE, 'error', shot.id, shot.index,
          `镜头 ${shot.id} 再次使用已在 ${destroyedProps.get(propId)} 损毁的道具「${propId}」`,
          '换一件完好道具，或先补修复/重新获得的桥镜头。', { prop: propId, destroyedAt: destroyedProps.get(propId) });
      } else if (!seenProps.has(propId) && !introducedHere.has(propId)) {
        issue(CAUSAL_ISSUE_CODES.PROP_UNINTRODUCED, 'error', shot.id, shot.index,
          `镜头 ${shot.id} 直接使用此前从未交代来源的道具「${propId}」`,
          '在更早镜头补道具的获得/交接动作，或在本镜先引入再使用。', { prop: propId });
      }
    }
    for (const propId of introducedHere) {
      seenProps.add(propId);
      destroyedProps.delete(propId);
    }
    for (const propId of usedHere) seenProps.add(propId);
    for (const propId of destroyedHere) destroyedProps.set(propId, shot.id);

    // Knowledge: learning in the same shot counts before acting on it.
    // A declared reveal shot makes the fact public from that shot onward;
    // initial knowers may act on it even before the public reveal.
    for (const fact of config.knowledge) {
      if (fact.revealedAtShotId === shot.id) knownFacts.add(`*::${fact.id}`);
    }
    const fallbackActor = shot.speaker || '*';
    for (const claim of parseKnowledgeClaims(c.learns, fallbackActor)) {
      knownFacts.add(`${claim.actor}::${resolveFactId(claim.fact)}`);
    }
    for (const claim of parseKnowledgeClaims(c.usesKnowledge, fallbackActor)) {
      const factId = resolveFactId(claim.fact);
      if (!knownFacts.has(`${claim.actor}::${factId}`) && !knownFacts.has(`*::${factId}`)) {
        issue(CAUSAL_ISSUE_CODES.KNOWLEDGE_PREMATURE, 'error', shot.id, shot.index,
          `镜头 ${shot.id} 中「${claim.actor}」提前使用了尚未得知的信息「${factId}」`,
          '在前置镜头补该角色得知信息的拍子，或推迟这句台词/行动。',
          { actor: claim.actor, fact: factId });
      }
    }

    for (const id of c.foreshadows) recordChain(foreshadowSetups, id, shot);
    for (const id of c.paysOff) recordChain(foreshadowPayoffs, id, shot);
  }

  // ---- 4) Foreshadowing chains (declared + per-shot) ----------------------
  const declaredChains = toList(input?.foreshadowing || input?.foreshadowings || input?.chains);
  for (const chain of declaredChains) {
    if (!chain || typeof chain !== 'object') continue;
    const id = cleanStr(chain.id || chain.label || chain.name);
    if (!id) continue;
    const setupRef = cleanStr(chain.setupShotId || chain.setup || chain.plantedAt);
    const payoffRef = cleanStr(chain.payoffShotId || chain.payoff || chain.resolvedAt);
    if (setupRef) {
      if (shotIndex.has(setupRef)) recordChain(foreshadowSetups, id, shots[shotIndex.get(setupRef)]);
      else issue(CAUSAL_ISSUE_CODES.FORESHADOWING_UNKNOWN_SHOT, 'error', setupRef, null,
        `伏笔「${id}」的埋设镜头 ${setupRef} 不存在`, '修正埋设镜头 id。', { foreshadowing: id });
    }
    if (payoffRef) {
      if (shotIndex.has(payoffRef)) recordChain(foreshadowPayoffs, id, shots[shotIndex.get(payoffRef)]);
      else issue(CAUSAL_ISSUE_CODES.FORESHADOWING_UNKNOWN_SHOT, 'error', payoffRef, null,
        `伏笔「${id}」的回收镜头 ${payoffRef} 不存在`, '修正回收镜头 id。', { foreshadowing: id });
    }
    if (chain.carryOver === true || chain.required === false) {
      foreshadowSetups.get(id)?.forEach((s) => { s.carryOver = true; });
    }
  }
  const chainIds = new Set([...foreshadowSetups.keys(), ...foreshadowPayoffs.keys()]);
  for (const id of chainIds) {
    const setups = (foreshadowSetups.get(id) || []).sort((a, b) => a.index - b.index);
    const payoffs = (foreshadowPayoffs.get(id) || []).sort((a, b) => a.index - b.index);
    for (const payoff of payoffs) {
      if (setups.length === 0) {
        issue(CAUSAL_ISSUE_CODES.FORESHADOWING_ORPHAN_PAYOFF, 'error', payoff.shotId, payoff.index,
          `镜头 ${payoff.shotId} 回收伏笔「${id}」，但此前从未埋设`, '在更早镜头补埋设拍，或删掉这次回收。',
          { foreshadowing: id });
      } else if (setups[0].index > payoff.index) {
        issue(CAUSAL_ISSUE_CODES.FORESHADOWING_ORDER, 'error', payoff.shotId, payoff.index,
          `伏笔「${id}」在 ${payoff.shotId} 先回收、到 ${setups[0].shotId} 才埋设，顺序倒置`,
          '把埋设镜头前移到回收之前。', { foreshadowing: id });
      }
    }
    if (setups.length > 0 && payoffs.length === 0) {
      const carryOver = setups.some((s) => s.carryOver);
      issue(CAUSAL_ISSUE_CODES.FORESHADOWING_UNPAID, carryOver ? 'warning' : 'error',
        setups[0].shotId, setups[0].index,
        `伏笔「${id}」在 ${setups[0].shotId} 埋下后本集没有回收${carryOver ? '（已标记跨集）' : ''}`,
        carryOver ? '确认跨集回收计划已登记。' : '补回收拍，或显式标记 carryOver 跨集。',
        { foreshadowing: id });
    }
  }

  // ---- 5) Motif chains from project config --------------------------------
  for (const motif of config.motifs) {
    const setupTerms = [...motif.aliases, ...motif.setupMarkers];
    const payoffTerms = motif.payoffMarkers;
    let firstSetup = null;
    let paidOff = false;
    for (const shot of shots) {
      const text = `${shot.actionText} ${shot.spokenText}`;
      const isSetup = mentionsAny(text, setupTerms);
      const isPayoff = payoffTerms.length > 0 && mentionsAny(text, payoffTerms);
      if (isSetup && !firstSetup) firstSetup = shot;
      if (isPayoff && firstSetup && shot.index >= firstSetup.index) paidOff = true;
      if (isPayoff && !firstSetup) {
        issue(CAUSAL_ISSUE_CODES.FORESHADOWING_ORPHAN_PAYOFF, 'error', shot.id, shot.index,
          `镜头 ${shot.id} 出现母题「${motif.name}」的回收信号，但此前没有埋设`,
          '先埋母题再回收。', { motif: motif.id });
      }
    }
    if (firstSetup && payoffTerms.length > 0 && !paidOff) {
      issue(CAUSAL_ISSUE_CODES.MOTIF_UNPAID, motif.required ? 'error' : 'warning',
        firstSetup.id, firstSetup.index,
        `母题「${motif.name}」在 ${firstSetup.id} 出现后没有回收拍`,
        '补回收拍，或在项目配置里把该母题标为非必需。', { motif: motif.id });
    }
  }

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return {
    schema: CAUSAL_GATE_SCHEMA,
    ok: errors.length === 0,
    blocked: errors.length > 0,
    errors,
    warnings,
    issues,
    findings: issues,
    metrics: {
      shotCount: shots.length,
      totalDurationSec: Math.round(totalDurationSec * 100) / 100,
      locationCount: locations.length,
      locations,
      zoneTransitions,
      avgShotsPerLocation: Math.round(avgShotsPerLocation * 100) / 100,
      foreshadowingCount: chainIds.size,
      propCount: config.props.length,
      motifCount: config.motifs.length,
    },
    phases: BEAT_PHASES.map((p) => ({ id: p.id, label: p.label, shotIds: phases.get(p.id).shotIds, meta: phases.get(p.id).meta })),
    graph: buildCausalGraph(input, { config }),
  };
}

export const auditCausalGate = evaluateCausalGate;

/** Throwing variant for pipeline gates; the report rides on error.report. */
export function assertCausalGate(input = {}, options = {}) {
  const report = evaluateCausalGate(input, options);
  if (!report.ok) {
    const err = new Error(`因果门禁未通过：${report.errors.map((e) => e.code).join(', ')}`);
    err.code = 'CAUSAL_GATE_BLOCKED';
    err.report = report;
    throw err;
  }
  return report;
}
