/**
 * Storyboard sheet (故事板整页) mode — minimal版.
 *
 * Design/contract adapted from shijue-aid/aid-studio auto_grid mode
 * (MIT License, Copyright 光子讯息杭州): grid painter contract
 * (grid_type + prompt), layout hard instruction written in Chinese and
 * English, thick white gutters, one action instant per cell addressed by
 * position, @图片N references picked exactly from a list (never invented),
 * sheet image as first reference with the dispatch line
 * 「按格子顺序切换为连续全画幅」 and first frame left empty.
 * ReelNode differences: cell count follows the segment's shot count
 * (3–6 per page, longer segments split into pages), image generation
 * stays on the subscription web bridge (Gemini web), video dispatch
 * stays on Google Flow, and the sheet must pass the user-only review
 * gate before any Flow dispatch.
 */

export const STORYBOARD_MODES = Object.freeze(['off', 'sheet']);
export const STORYBOARD_MIN_CELLS = 3;
export const STORYBOARD_MAX_CELLS = 6;
export const STORYBOARD_DISPATCH_HEADER =
  '@图片0[分镜宫格图]为参考分镜图，按格子顺序切换为连续全画幅。';

const POSITION_LABELS = Object.freeze({
  3: ['左', '中', '右'],
  4: ['左上', '右上', '左下', '右下'],
  5: ['上排左', '上排中', '上排右', '下排左', '下排中'],
  6: ['上排左', '上排中', '上排右', '下排左', '下排中', '下排右'],
});

const LAYOUTS = Object.freeze({
  3: { gridType: '三宫格', rows: 1, cols: 3, zh: '横向三等分', en: 'a single row of 3 equal panels' },
  4: { gridType: '四宫格', rows: 2, cols: 2, zh: '2×2 四等分', en: 'a 2x2 grid of 4 equal panels' },
  5: { gridType: '五宫格', rows: 2, cols: 3, zh: '上排三格下排两格', en: '5 panels, 3 on the top row and 2 on the bottom row' },
  6: { gridType: '六宫格', rows: 2, cols: 3, zh: '2×3 六等分', en: 'a 2x3 grid of 6 equal panels' },
});

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeStoryboardMode(value) {
  const mode = clean(String(value ?? '')).toLowerCase();
  return STORYBOARD_MODES.includes(mode) ? mode : 'off';
}

/** Segment-level mode wins over project-level; anything unknown is off. */
export function resolveStoryboardMode(projectMode, segmentMode) {
  const segment = clean(String(segmentMode ?? '')).toLowerCase();
  if (STORYBOARD_MODES.includes(segment)) return segment;
  return normalizeStoryboardMode(projectMode);
}

function shotText(shot) {
  if (!shot || typeof shot !== 'object') return clean(String(shot ?? ''));
  const parts = [
    clean(shot.scene || shot.location),
    clean(shot.shotSize || shot.framing),
    clean(shot.subject || shot.characters),
    clean(shot.action || shot.description || shot.prompt),
    clean(shot.camera || shot.movement),
  ].filter(Boolean);
  return parts.join('，');
}

/**
 * Split segment shots into pages of 3–6 cells.
 * Fewer than 3 shots are padded with natural intermediate states of the
 * last shot (aid-studio rule: 段数不足补自然中间态，不重复文字);
 * more than 6 split into balanced pages (7 -> 4+3, 13 -> 5+4+4).
 */
export function planStoryboardPages(shots) {
  const list = (Array.isArray(shots) ? shots : [])
    .map((shot) => ({ shot, text: shotText(shot) }))
    .filter((entry) => entry.text);
  if (list.length === 0) {
    return { ok: false, error: 'STORYBOARD_SHOTS_EMPTY', code: 'STORYBOARD_SHOTS_EMPTY', message: '故事板模式需要段内镜头（storyboardShots），为空已阻断' };
  }
  const cells = list.map((entry, i) => ({
    shotIndex: i,
    text: entry.text,
    dialogue: entry.shot && typeof entry.shot === 'object' ? clean(entry.shot.dialogue) : '',
    intermediate: false,
  }));
  while (cells.length < STORYBOARD_MIN_CELLS) {
    const base = cells[cells.length - 1];
    cells.push({
      shotIndex: base.shotIndex,
      text: `${base.text}（动作自然延续的中间态，姿态与表情推进一拍，不重复上一格画面）`,
      dialogue: '',
      intermediate: true,
    });
  }
  const pageCount = Math.ceil(cells.length / STORYBOARD_MAX_CELLS);
  const pages = [];
  let offset = 0;
  for (let p = 0; p < pageCount; p += 1) {
    const remaining = cells.length - offset;
    const pagesLeft = pageCount - p;
    const size = Math.ceil(remaining / pagesLeft);
    pages.push(cells.slice(offset, offset + size));
    offset += size;
  }
  return { ok: true, pages, shotCount: list.length, cellCount: cells.length };
}

/**
 * Compile one storyboard sheet page into the grid-painter contract
 * { grid_type, prompt } plus structured cells.
 * references: exact reference list [{name}] rendered as @图片N[name];
 * only listed references may be cited (禁止杜撰).
 */
export function compileStoryboardSheetPage({ cells, references = [], style = '', aspect = '16:9' } = {}) {
  const list = Array.isArray(cells) ? cells : [];
  const count = list.length;
  const layout = LAYOUTS[count];
  if (!layout) {
    return { ok: false, error: 'STORYBOARD_CELL_COUNT', code: 'STORYBOARD_CELL_COUNT', message: `故事板单页格数必须为 ${STORYBOARD_MIN_CELLS}–${STORYBOARD_MAX_CELLS}，收到 ${count}` };
  }
  const positions = POSITION_LABELS[count];
  const refList = (Array.isArray(references) ? references : [])
    .map((ref, i) => {
      const name = clean(ref && (ref.name || ref.label || ref.title));
      return name ? `@图片${i + 1}[${name}]` : '';
    })
    .filter(Boolean);
  const cellLines = list.map((cell, i) => {
    const dialogue = cell.dialogue ? `，台词情绪：${cell.dialogue}（只表现口型与表情，画面不出现文字）` : '';
    return `第${i + 1}格（${positions[i]}）：${cell.text}${dialogue}。只定格一个动作瞬间。`;
  });
  const styleLine = clean(style) ? `整体画风：${clean(style)}，各格画风、角色外观、道具与轴线保持一致。` : '各格画风、角色外观、道具与轴线保持一致，写实摄影质感联系表。';
  const refLine = refList.length > 0
    ? `参考图清单（只能从清单精确引用，禁止杜撰清单外的人物与道具）：${refList.join('、')}。`
    : '';
  const prompt = [
    `生成一张${layout.gridType}分镜宫格图：${layout.zh}，${count} 个等大独立矩形画面，格与格之间用粗白分隔线（gutter）完全隔开。`,
    `Layout: ${layout.en}, equal-sized independent rectangular panels separated by thick white gutters. No collage overlap, no picture-in-picture, no panel bleeding into another.`,
    styleLine,
    refLine,
    ...cellLines,
    `画面比例 ${clean(aspect) || '16:9'}。画面内不出现格号、标签、字幕、对白文字或水印；每格都是完整独立的电影画面。`,
  ].filter(Boolean).join('\n');
  return {
    ok: true,
    grid_type: layout.gridType,
    cellCount: count,
    layout: { rows: layout.rows, cols: layout.cols },
    positions: [...positions],
    cells: list.map((cell, i) => ({ position: positions[i], shotIndex: cell.shotIndex, intermediate: Boolean(cell.intermediate), text: cell.text })),
    prompt,
  };
}

/** Compile a whole segment: pages[] each with grid_type + prompt. */
export function compileStoryboardSheet({ shots, references = [], style = '', aspect = '16:9' } = {}) {
  const planned = planStoryboardPages(shots);
  if (!planned.ok) return planned;
  const pages = [];
  for (const cells of planned.pages) {
    const page = compileStoryboardSheetPage({ cells, references, style, aspect });
    if (!page.ok) return page;
    pages.push(page);
  }
  return { ok: true, shotCount: planned.shotCount, cellCount: planned.cellCount, pageCount: pages.length, pages };
}

function bindingFields(source) {
  const out = {};
  for (const key of ['id', 'path', 'url', 'uri', 'mediaUrl', 'relPath', 'outputPath', 'sha256']) {
    const value = clean(source && source[key]);
    if (value) out[key] = value;
  }
  return out;
}

export function hasStoryboardSheetBinding(sheet) {
  if (!sheet || typeof sheet !== 'object') return false;
  const image = sheet.image && typeof sheet.image === 'object' ? sheet.image : sheet;
  return Object.keys(bindingFields(image)).length > 0;
}

/**
 * Build the Flow dispatch binding for an approved sheet page:
 * sheet entry for referenceOrder[0], dispatch header, first frame empty.
 */
export function buildStoryboardDispatchBinding(sheet) {
  const image = sheet && sheet.image && typeof sheet.image === 'object' ? sheet.image : sheet;
  const entry = {
    type: 'storyboard',
    role: 'storyboard_sheet',
    ...bindingFields(image),
    name: clean(sheet && sheet.name) || '分镜宫格图',
  };
  return { entry, header: STORYBOARD_DISPATCH_HEADER, firstFrame: null };
}
