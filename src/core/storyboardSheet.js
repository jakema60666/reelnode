/**
 * Storyboard sheet (故事板整页) mode — minimal版.
 *
 * Design/contract adapted from auto-grid storyboard-sheet mode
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

export const STORYBOARD_MODES = Object.freeze(['off', 'sheet', 'sketch']);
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
 * last shot (grid rule: 段数不足补自然中间态，不重复文字);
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
export function buildStoryboardDispatchBinding(sheet, mode = 'sheet') {
  const image = sheet && sheet.image && typeof sheet.image === 'object' ? sheet.image : sheet;
  const sketch = mode === 'sketch';
  const entry = {
    type: 'storyboard',
    role: sketch ? 'sketch_storyboard' : 'storyboard_sheet',
    ...bindingFields(image),
    name: clean(sheet && sheet.name) || '分镜宫格图',
  };
  return { entry, header: sketch ? SKETCH_DISPATCH_HEADER : STORYBOARD_DISPATCH_HEADER, firstFrame: null };
}

/**
 * Sketch storyboard （素描五色标注故事板）: pencil-sketch panels with a
 * five-colour director-annotation layer — red action, blue camera,
 * green composition, orange lighting, purple sound/dialogue — plus
 * numbered cells, dialogue bubbles and a footer legend. It is an
 * optional mode beside the realistic contact sheet ('sheet'): the
 * whole page rides as one reference and the annotations are
 * instructions that must not appear in the generated frames.
 */
export const SKETCH_ANNOTATION_COLORS = Object.freeze([
  { key: 'action', label: '动作', hex: '#d92b2b' },
  { key: 'camera', label: '运镜', hex: '#2563eb' },
  { key: 'composition', label: '构图', hex: '#1d9e57' },
  { key: 'lighting', label: '灯光', hex: '#e07b12' },
  { key: 'sound', label: '声音/台词', hex: '#7c3aed' },
]);
export const SKETCH_DISPATCH_HEADER =
  '@图片0[素描故事板]为参考分镜图，按格号顺序切换为连续全画幅；五色批注、格号、气泡与图例是指令，不入画。';

function sketchAnnotations(shot, cell) {
  const s = shot && typeof shot === 'object' ? shot : {};
  const pick = (...keys) => {
    for (const k of keys) { const v = clean(s[k]); if (v) return v; }
    return '';
  };
  const dialogue = pick('dialogue') || clean(cell && cell.dialogue);
  const speaker = pick('speaker', 'subject', 'characters');
  return {
    action: pick('actionAnnotation', 'action', 'description', 'prompt') || clean(cell && cell.text),
    camera: pick('cameraAnnotation', 'camera', 'movement', 'cameraMovement') || '固定机位',
    composition: pick('compositionAnnotation', 'composition', 'shotSize', 'framing')
      || [pick('scene', 'location'), speaker].filter(Boolean).join('，') || '主体居中',
    lighting: pick('lightingAnnotation', 'lighting', 'light') || '自然光，主体面部可读',
    sound: pick('soundAnnotation', 'sound', 'audio', 'emotion')
      || (dialogue ? `台词情绪贴合：${dialogue}` : '环境声，无台词'),
    dialogue,
    speaker,
  };
}

/** Compile one sketch page: prompt contract + structured annotations. */
export function compileSketchStoryboardPage({ cells, references = [], aspect = '16:9' } = {}) {
  const list = Array.isArray(cells) ? cells : [];
  const count = list.length;
  const layout = LAYOUTS[count];
  if (!layout) {
    return { ok: false, error: 'STORYBOARD_CELL_COUNT', code: 'STORYBOARD_CELL_COUNT', message: `故事板单页格数必须为 ${STORYBOARD_MIN_CELLS}–${STORYBOARD_MAX_CELLS}，收到 ${count}` };
  }
  const positions = POSITION_LABELS[count];
  const enriched = list.map((cell, i) => ({
    position: positions[i],
    shotIndex: cell.shotIndex,
    intermediate: Boolean(cell.intermediate),
    text: cell.text,
    annotations: sketchAnnotations(cell.shot, cell),
  }));
  const refList = (Array.isArray(references) ? references : [])
    .map((ref, i) => {
      const name = clean(ref && (ref.name || ref.label || ref.title));
      return name ? `@图片${i + 1}[${name}]` : '';
    })
    .filter(Boolean);
  const cellLines = enriched.map((cell, i) => {
    const a = cell.annotations;
    const bubble = a.dialogue ? `黑色气泡框写台词原文「${a.dialogue}」；` : '无台词气泡；';
    return `第${i + 1}格（${cell.position}，左上角黑色粗体格号 ${i + 1}）：黑白铅笔素描，${cell.text}。`
      + `红字批注动作「${a.action}」并画红色动作箭头指向主体；蓝字批注运镜「${a.camera}」；`
      + `绿字批注构图「${a.composition}」；橙字批注灯光「${a.lighting}」；紫字批注声音「${a.sound}」；${bubble}`
      + '只定格一个动作瞬间。';
  });
  const prompt = [
    `生成一张导演故事板整页：${layout.zh}，${count} 格横幅宽幅画面，黑白铅笔素描单色（只有批注带颜色），格与格之间粗黑分隔线。`,
    `Layout: ${layout.en}, black-and-white pencil sketch panels, thick black gutters, bold black cell numbers at each panel's top-left.`,
    '每格五色小字批注贴格内角落：红=动作（带箭头）、蓝=运镜、绿=构图、橙=灯光、紫=声音/台词；台词用黑色气泡框写原文。',
    ...(refList.length ? [`参考图清单（只能从清单精确引用，禁止杜撰）：${refList.join('、')}。`] : []),
    ...cellLines,
    '页脚一整条图例：红=动作、蓝=运镜、绿=构图、橙=灯光、紫=声音/台词、黑=格号与气泡。',
    `画面比例 ${clean(aspect) || '16:9'}。批注、格号、气泡、图例都是导演指令，正式画面不出现这些文字与标记。`,
  ].join('\n');
  return {
    ok: true,
    variant: 'sketch',
    grid_type: layout.gridType,
    cellCount: count,
    layout: { rows: layout.rows, cols: layout.cols },
    positions: [...positions],
    cells: enriched,
    legend: SKETCH_ANNOTATION_COLORS.map((c) => ({ ...c })),
    prompt,
  };
}

/** Compile a whole segment as sketch pages (3–6 cells per page). */
export function compileSketchStoryboard({ shots, references = [], aspect = '16:9' } = {}) {
  const planned = planStoryboardPages(shots);
  if (!planned.ok) return planned;
  // planStoryboardPages drops the raw shot; reattach by shotIndex so
  // annotation fields (camera/lighting/dialogue...) survive.
  const shotList = Array.isArray(shots) ? shots : [];
  const pages = [];
  for (const cells of planned.pages) {
    const withShots = cells.map((cell) => ({ ...cell, shot: shotList[cell.shotIndex] || null }));
    const page = compileSketchStoryboardPage({ cells: withShots, references, aspect });
    if (!page.ok) return page;
    pages.push(page);
  }
  return { ok: true, variant: 'sketch', shotCount: planned.shotCount, cellCount: planned.cellCount, pageCount: pages.length, pages };
}

function escXml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function wrapText(text, maxChars) {
  const t = clean(text);
  const lines = [];
  for (let i = 0; i < t.length && lines.length < 3; i += maxChars) {
    lines.push(t.slice(i, i + maxChars));
  }
  if (t.length > maxChars * 3 && lines.length === 3) lines[2] = `${lines[2].slice(0, maxChars - 1)}…`;
  return lines.length ? lines : [''];
}

/**
 * Deterministic SVG rendering of one sketch page: pencil panels,
 * numbered cells, five-colour annotations with an action arrow,
 * dialogue bubbles and the footer legend. This is the local
 * annotation layer — readable by construction, no image model.
 */
export function renderSketchStoryboardSvg(page, { width = 1600, height = 900, title = '' } = {}) {
  const cells = page && Array.isArray(page.cells) ? page.cells : [];
  const count = cells.length;
  const layout = LAYOUTS[count] || { rows: 2, cols: 3 };
  const legendH = 64;
  const titleH = title ? 48 : 16;
  const gridH = height - legendH - titleH;
  const cols = layout.cols;
  const rows = layout.rows;
  const cellW = width / cols;
  const cellH = gridH / rows;
  const colorOf = Object.fromEntries(SKETCH_ANNOTATION_COLORS.map((c) => [c.key, c.hex]));
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#f4f1ea"/>`);
  if (title) {
    parts.push(`<text x="24" y="34" font-family="sans-serif" font-size="26" font-weight="700" fill="#1a1a1a">${escXml(title)}</text>`);
  }
  cells.forEach((cell, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    // 5 cells: top row 3, bottom row 2 stretched — keep grid simple:
    // bottom-row cells widen to fill the page like the reference form.
    let x = col * cellW;
    let w = cellW;
    if (count === 5 && row === 1) { w = width / 2; x = (i - 3) * w; }
    const y = titleH + row * cellH;
    const a = cell.annotations || sketchAnnotations(null, cell);
    parts.push(`<g>`);
    parts.push(`<rect x="${x + 4}" y="${y + 4}" width="${w - 8}" height="${cellH - 8}" fill="#fdfcf8" stroke="#111" stroke-width="5"/>`);
    // Pencil hatch backdrop + simple figure(s): sketch layer, monochrome.
    for (let hx = 0; hx < 6; hx += 1) {
      const lx = x + 24 + hx * ((w - 48) / 6);
      parts.push(`<line x1="${lx}" y1="${y + cellH - 90}" x2="${lx + 26}" y2="${y + 70}" stroke="#c9c4b8" stroke-width="2"/>`);
    }
    const figX = x + w * 0.38;
    const figY = y + cellH * 0.52;
    const figR = Math.min(34, cellH * 0.11);
    parts.push(`<circle cx="${figX}" cy="${figY - figR * 2.1}" r="${figR}" fill="none" stroke="#333" stroke-width="4"/>`);
    parts.push(`<path d="M ${figX} ${figY - figR * 1.1} L ${figX - 8} ${figY + figR * 1.6} M ${figX} ${figY - figR * 0.4} L ${figX - figR * 1.7} ${figY + figR * 0.5} M ${figX} ${figY - figR * 0.4} L ${figX + figR * 1.9} ${figY - figR * 0.2} M ${figX - 8} ${figY + figR * 1.6} L ${figX - figR * 1.2} ${figY + figR * 3.1} M ${figX - 8} ${figY + figR * 1.6} L ${figX + figR * 1.1} ${figY + figR * 3.1}" stroke="#333" stroke-width="4" fill="none" stroke-linecap="round"/>`);
    const fig2X = x + w * 0.68;
    parts.push(`<circle cx="${fig2X}" cy="${figY - figR * 1.7}" r="${figR * 0.85}" fill="none" stroke="#555" stroke-width="4"/>`);
    parts.push(`<path d="M ${fig2X} ${figY - figR * 0.85} L ${fig2X + 6} ${figY + figR * 1.8} M ${fig2X} ${figY - figR * 0.2} L ${fig2X - figR * 1.5} ${figY + figR * 0.6} M ${fig2X + 6} ${figY + figR * 1.8} L ${fig2X - figR} ${figY + figR * 3.1} M ${fig2X + 6} ${figY + figR * 1.8} L ${fig2X + figR * 1.2} ${figY + figR * 3.1}" stroke="#555" stroke-width="4" fill="none" stroke-linecap="round"/>`);
    // Red action arrow toward the subject.
    parts.push(`<path d="M ${x + w * 0.16} ${y + cellH * 0.34} Q ${x + w * 0.26} ${y + cellH * 0.2} ${figX - figR * 1.4} ${figY - figR * 1.2}" stroke="${colorOf.action}" stroke-width="4" fill="none" marker-end="url(#arrowRed)"/>`);
    // Cell number, bold black top-left.
    parts.push(`<text x="${x + 20}" y="${y + 52}" font-family="sans-serif" font-size="44" font-weight="800" fill="#111">${i + 1}</text>`);
    // Scene/action caption (pencil layer text).
    wrapText(cell.text, Math.max(10, Math.floor(w / 30))).slice(0, 2).forEach((line, li) => {
      parts.push(`<text x="${x + 72}" y="${y + 40 + li * 24}" font-family="sans-serif" font-size="19" fill="#222">${escXml(line)}</text>`);
    });
    // Dialogue bubble.
    if (a.dialogue) {
      const bubbleLines = wrapText(a.dialogue, Math.max(8, Math.floor(w / 34)));
      const bw = Math.min(w - 48, Math.max(180, bubbleLines[0].length * 22 + 36));
      const bh = 30 + bubbleLines.length * 26;
      const bx = x + w - bw - 24;
      const by = y + 96;
      parts.push(`<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="16" fill="#fff" stroke="#111" stroke-width="3"/>`);
      parts.push(`<path d="M ${bx + 30} ${by + bh} L ${figX + figR} ${figY - figR * 2.4} L ${bx + 58} ${by + bh}" fill="#fff" stroke="#111" stroke-width="3"/>`);
      bubbleLines.forEach((line, li) => {
        parts.push(`<text x="${bx + 16}" y="${by + 34 + li * 26}" font-family="sans-serif" font-size="20" fill="#111">${escXml(line)}</text>`);
      });
    }
    // Five-colour annotations along the cell foot.
    const notes = [
      ['action', a.action], ['camera', a.camera], ['composition', a.composition],
      ['lighting', a.lighting], ['sound', a.sound],
    ];
    notes.forEach(([key, text], ni) => {
      const label = SKETCH_ANNOTATION_COLORS.find((c) => c.key === key).label;
      const ny = y + cellH - 108 + ni * 21;
      const short = wrapText(`${label}：${text}`, Math.max(12, Math.floor((w - 40) / 18.5)))[0];
      parts.push(`<text x="${x + 18}" y="${ny}" font-family="sans-serif" font-size="17" font-weight="600" fill="${colorOf[key]}">${escXml(short)}</text>`);
    });
    parts.push('</g>');
  });
  parts.push(`<defs><marker id="arrowRed" markerWidth="10" markerHeight="10" refX="7" refY="3" orient="auto"><path d="M0,0 L8,3 L0,6 Z" fill="${colorOf.action}"/></marker></defs>`);
  // Footer legend strip.
  const ly = height - legendH;
  parts.push(`<rect x="0" y="${ly}" width="${width}" height="${legendH}" fill="#171717"/>`);
  const legendItems = [...SKETCH_ANNOTATION_COLORS, { key: 'black', label: '格号/气泡', hex: '#f4f1ea' }];
  legendItems.forEach((item, i) => {
    const lx = 28 + i * (width / legendItems.length);
    parts.push(`<rect x="${lx}" y="${ly + 20}" width="26" height="14" fill="${item.hex}"/>`);
    parts.push(`<text x="${lx + 36}" y="${ly + 34}" font-family="sans-serif" font-size="20" fill="#f4f1ea">${escXml(item.label)}</text>`);
  });
  parts.push(`<text x="28" y="${ly + 56}" font-family="sans-serif" font-size="15" fill="#b8b2a4">五色批注、格号、气泡、图例为导演指令，不入画 · 按格号顺序切换为连续全画幅</text>`);
  parts.push('</svg>');
  return parts.join('\n');
}
