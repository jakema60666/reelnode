/**
 * ReelNode — pure frustum/composition binding module.
 *
 * Reuses compileComposition() from ./previsStage.js (single projection truth)
 * to bind blocking-table present characters to reference-image @图N slots,
 * accounting for an optional framing-shot slot (default slot 1).
 *
 * Pure logic only: no fs, no network, no side effects, never mutates inputs.
 */

import { compileComposition } from './previsStage.js';

const POSTURE_LABEL = Object.freeze({
  stand: '站立',
  sit: '坐',
  kneel: '跪',
  lie: '躺',
  crouch: '蹲',
});

const cleanStr = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());

function normalizeFramingSlot(raw) {
  if (raw === undefined) return 1;
  if (raw === false || raw === null || raw === 0) return null;
  const n = Number(raw);
  if (Number.isInteger(n) && n > 0) return n;
  return null;
}

function parseExplicitSlot(raw) {
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeRefEntry(raw, rawIndex) {
  if (typeof raw === 'string') {
    const label = cleanStr(raw);
    return {
      rawIndex,
      characterId: '',
      matchNames: label ? [label] : [],
      displayName: label,
      explicitSlot: null,
      slot: null,
    };
  }
  if (!raw || typeof raw !== 'object') {
    return {
      rawIndex,
      characterId: '',
      matchNames: [],
      displayName: '',
      explicitSlot: null,
      slot: null,
    };
  }
  const nestedChar = raw.character && typeof raw.character === 'object' ? raw.character : {};
  const characterId = cleanStr(raw.characterId ?? nestedChar.id ?? raw.id);
  const nameCandidates = [raw.name, raw.label, raw.characterName, nestedChar.name];
  const matchNames = [];
  for (const cand of nameCandidates) {
    const s = cleanStr(cand);
    if (s && !matchNames.includes(s)) matchNames.push(s);
  }
  const displayName = matchNames[0] || characterId || '';
  return {
    rawIndex,
    characterId,
    matchNames,
    displayName,
    explicitSlot: parseExplicitSlot(raw.slot),
    slot: null,
  };
}

function assignReferenceSlots(entries, framingSlot, warnings) {
  const usedSlots = new Set();
  if (framingSlot !== null) usedSlots.add(framingSlot);

  // Pass 1: honor explicit positive integer slots and warn on framing collisions.
  for (const entry of entries) {
    if (entry.explicitSlot === null) continue;
    entry.slot = entry.explicitSlot;
    if (framingSlot !== null && entry.explicitSlot === framingSlot) {
      warnings.push({
        code: 'FRAMING_SLOT_COLLISION',
        message: `参考图「${entry.displayName || `#${entry.rawIndex}`}」显式槽位 @图${entry.explicitSlot} 与取景图占槽 @图${framingSlot} 冲突`,
        characterId: entry.characterId || null,
        name: entry.displayName || null,
        slot: entry.explicitSlot,
        framingSlot,
        refIndex: entry.rawIndex,
      });
    }
    usedSlots.add(entry.explicitSlot);
  }

  // Pass 2: assign sequential slots skipping framingSlot and explicit slots.
  let nextSlot = 1;
  for (const entry of entries) {
    if (entry.slot !== null) continue;
    while (usedSlots.has(nextSlot)) nextSlot += 1;
    entry.slot = nextSlot;
    usedSlots.add(nextSlot);
    nextSlot += 1;
  }
}

function findMatchingRefs(subject, entries) {
  const charId = cleanStr(subject.characterId);
  if (charId) {
    const byId = entries.filter((e) => e.characterId && e.characterId === charId);
    if (byId.length > 0) return { mode: 'characterId', matches: byId };
  }
  const name = cleanStr(subject.name);
  if (name) {
    const byName = entries.filter((e) => e.matchNames.includes(name));
    if (byName.length > 0) return { mode: 'name', matches: byName };
  }
  return { mode: null, matches: [] };
}

function buildDeclaration(subjects, framingSlot) {
  const lines = ['【取景构图与角色绑定】'];
  if (framingSlot !== null) {
    lines.push(
      `@图${framingSlot}为取景图，只锁构图、机位与人物站位关系，图中彩色人偶不入画；按以下绑定替换为对应角色：`,
    );
  } else {
    lines.push('当前取景图不占参考槽位，仅按以下机位投影站位与角色参考图绑定执行：');
  }

  for (const s of subjects) {
    const who = s.name || s.characterId || `角色${(s.index ?? 0) + 1}`;
    const colorPrefix = s.color && s.color.name ? `${s.color.name}人偶=` : '';
    const postureText = POSTURE_LABEL[s.posture] || '站立';
    const taskText = s.task ? `，${s.task}` : '';

    if (!s.inFrame) {
      const boundNote = s.bound
        ? `（即使已绑定${s.refLabel}参考图也不因此入画）`
        : '（未绑定参考图）';
      lines.push(
        `- ${colorPrefix}${who}${s.bound ? `（${s.refLabel}）` : ''}：在本机位画外、不入画、勿凭空添加${boundNote}。`,
      );
      continue;
    }

    if (s.bound) {
      lines.push(
        `- ${colorPrefix}${who}（${s.refLabel}）：横向${s.xPercent}%、纵向中心${s.centerYPercent}%、身高占画面${s.heightPercent}%，${postureText}${taskText}，采用${s.refLabel}外貌服装。`,
      );
    } else {
      lines.push(
        `- ${colorPrefix}${who}（未绑定参考图）：横向${s.xPercent}%、纵向中心${s.centerYPercent}%、身高占画面${s.heightPercent}%，${postureText}${taskText}，未绑定参考图，需补充角色参考图以锁定外貌服装。`,
      );
    }
  }
  return lines.join('\n');
}

/**
 * Compile blocking projection via compileComposition() and bind each present
 * character to a reference-image slot (@图N).
 *
 * @param {object} blocking - Blocking table accepted by compileComposition.
 * @param {Array<string|object>} [referenceImages=[]] - Ordered reference image entries.
 * @param {object} [opts={}] - Options forwarded to compileComposition plus framingSlot.
 */
export function buildFrustumBinding(blocking, referenceImages = [], opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const framingSlot = normalizeFramingSlot(safeOpts.framingSlot);
  const comp = compileComposition(blocking, safeOpts);

  const warnings = [];
  const rawRefs = Array.isArray(referenceImages) ? referenceImages : [];
  const refEntries = rawRefs.map((entry, idx) => normalizeRefEntry(entry, idx));
  assignReferenceSlots(refEntries, framingSlot, warnings);

  const refUsageByIndex = new Map();
  const subjects = comp.subjects.map((s) => {
    const { mode, matches } = findMatchingRefs(s, refEntries);
    const chosen = matches.length > 0 ? matches[0] : null;
    const who = s.name || s.characterId || `角色${(s.index ?? 0) + 1}`;

    if (!chosen) {
      warnings.push({
        code: 'UNBOUND_CHARACTER',
        message: `角色「${who}」未匹配到任何参考图`,
        characterId: s.characterId || null,
        name: s.name || null,
      });
    } else {
      if (matches.length > 1) {
        warnings.push({
          code: 'AMBIGUOUS_REFERENCE_MATCH',
          message: `角色「${who}」按 ${mode} 匹配到 ${matches.length} 张参考图，已确定取首个匹配（@图${chosen.slot}）`,
          characterId: s.characterId || null,
          name: s.name || null,
          matchMode: mode,
          chosenSlot: chosen.slot,
          matchedIndexes: matches.map((m) => m.rawIndex),
        });
      }
      const prevUsers = refUsageByIndex.get(chosen.rawIndex) || [];
      if (prevUsers.length > 0) {
        warnings.push({
          code: 'DUPLICATE_REFERENCE_BINDING',
          message: `参考图 @图${chosen.slot} 同时被绑定给多个角色（已有：${prevUsers.join('、')}，当前：${who}）`,
          characterId: s.characterId || null,
          name: s.name || null,
          slot: chosen.slot,
          refIndex: chosen.rawIndex,
        });
      }
      prevUsers.push(who);
      refUsageByIndex.set(chosen.rawIndex, prevUsers);
    }

    return {
      ...s,
      characterId: s.characterId,
      name: s.name,
      xPercent: s.xPercent,
      centerYPercent: s.centerYPercent,
      heightPercent: s.heightPercent,
      inFrame: s.inFrame,
      slot: chosen ? chosen.slot : null,
      refLabel: chosen ? `@图${chosen.slot}` : null,
      bound: Boolean(chosen),
    };
  });

  const declaration = buildDeclaration(subjects, framingSlot);

  return {
    ok: warnings.length === 0,
    subjects,
    declaration,
    warnings,
    framingSlot,
    segmentId: comp.segmentId,
    sceneId: comp.sceneId,
    camera: { ...comp.camera },
    aspectRatio: comp.aspectRatio,
    aspect: comp.aspect,
    aspectW: comp.aspectW,
    aspectH: comp.aspectH,
    pitchDeg: comp.pitchDeg,
    evidenceOnly: true,
    approved: false,
    autoApproved: false,
  };
}
