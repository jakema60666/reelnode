import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const HTML_PATH = path.join(REPO_ROOT, 'reelnode-mvp.html');
const CSS_PATH = path.join(REPO_ROOT, 'canvas/mvp-mobile-tabs.css');
const JS_PATH = path.join(REPO_ROOT, 'canvas/mvp-mobile-tabs.js');

const EXPECTED_TABS = [
  { id: 'mobTabProgress', tab: 'progress', label: '进度', controls: 'mobPanelProgress' },
  { id: 'mobTabCanvas', tab: 'canvas', label: '画布', controls: 'viewport' },
  { id: 'mobTabAssets', tab: 'assets', label: '资产', controls: 'mobPanelAssets' },
  { id: 'mobTabProfile', tab: 'profile', label: '我的', controls: 'mobPanelProfile' },
];

const EXPECTED_PALETTE_TYPES = [
  'script',
  'text',
  'image',
  'video',
  'audio',
  'compose',
  'character_card',
  'scene_card',
  'turnaround_4',
  'anchor_grid',
];

const EXPECTED_TOOLBAR_BUTTON_IDS = [
  'btnUndo', 'btnRedo', 'btnGroup', 'btnBoxSelect', 'btnSnap', 'btnAutoLayout', 'btnFit',
  'btnLocateChar', 'btnLocateScene', 'btnViewCanvas', 'btnViewStoryboard',
  'btnAiMenu', 'btnScriptImport', 'btnQueuePanel', 'btnSegmentPrompt', 'btnSensitiveCheck',
  'btnQualityGates', 'btnFlowPlan', 'btnVoicePipeline', 'btnTurnaroundBackfill',
  'btnChapterPipeline', 'btnDirectorStage', 'btnTimelineEditor', 'btnMulticamGrid',
  'btnLightingPresets', 'btnCharacterWardrobe', 'btnStylePacks',
  'btnAssetLibrary', 'btnLogs', 'btnToggleInsp', 'btnSettings',
  'btnBatchRun', 'btnContactSheet', 'btnExportCsv', 'btnExportJson', 'btnImportJson', 'btnResetDemo',
];

test('r71: reelnode-mvp.html loads mvp-mobile-tabs.css last and mvp-mobile-tabs.js last', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  const cssLinks = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((m) => m[1]);
  const jsScripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);

  assert.equal(cssLinks[cssLinks.length - 1], './canvas/mvp-mobile-tabs.css', 'canvas/mvp-mobile-tabs.css must be the last stylesheet');
  assert.equal(jsScripts[jsScripts.length - 1], './canvas/mvp-mobile-tabs.js', 'canvas/mvp-mobile-tabs.js must be the last script');
});

test('r71: mvp-mobile-tabs.js parses cleanly with zero syntax errors and no dangerous APIs', () => {
  const js = fs.readFileSync(JS_PATH, 'utf-8');
  assert.doesNotThrow(() => new vm.Script(js, { filename: 'canvas/mvp-mobile-tabs.js' }));
  assert.doesNotMatch(js, /\beval\s*\(|new Function\s*\(/, 'must not use eval or new Function');
  assert.ok(js.includes('safeHtml('), 'must escape dynamic HTML');
  assert.ok(js.includes('safeMediaUrl('), 'must validate media URLs');
  assert.ok(!js.includes('generateDemoFrame('), 'must not fabricate fake thumbnails');
});

test('r71: bottom four-tab bar replaces old mobileBottomBar buttons with accessible tablist', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  const navMatch = html.match(/<nav[^>]*id="mobileBottomBar"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(navMatch, 'mobileBottomBar nav element must exist');
  assert.ok(navMatch[0].includes('role="tablist"'), 'mobileBottomBar must have role="tablist"');

  for (const t of EXPECTED_TABS) {
    assert.ok(navMatch[1].includes(`id="${t.id}"`), `missing tab id ${t.id}`);
    assert.ok(navMatch[1].includes(`data-mob-tab="${t.tab}"`), `missing data-mob-tab="${t.tab}"`);
    assert.ok(navMatch[1].includes(`aria-controls="${t.controls}"`), `missing aria-controls="${t.controls}"`);
    assert.ok(navMatch[1].includes('role="tab"'), 'tabs must have role="tab"');
    assert.ok(navMatch[1].includes(`>${t.label}<`), `missing tab label ${t.label}`);
  }
  assert.ok(navMatch[1].includes('aria-selected="true"'), 'default tab must have aria-selected="true"');
  assert.ok(navMatch[1].includes('aria-selected="false"'), 'inactive tabs must have aria-selected="false"');

  assert.ok(html.includes('id="mobPanelProgress"'), 'missing Progress panel');
  assert.ok(html.includes('id="mobPanelAssets"'), 'missing Assets panel');
  assert.ok(html.includes('id="mobPanelProfile"'), 'missing Profile panel');
  assert.ok(html.includes('id="mobFabAdd"'), 'missing FAB + button');
  assert.ok(html.includes('id="mobActionSheet"'), 'missing FAB action sheet');
  assert.ok(html.includes('id="mobSheetHandle"'), 'missing FAB action sheet handle');
  assert.ok(html.includes('id="mobSheetBackdrop"'), 'missing FAB sheet backdrop');
  assert.ok(html.includes('id="mobSheetClose"'), 'missing FAB sheet close button');
  assert.ok(html.includes('id="inspDrawerHandle"'), 'missing inspector drawer handle');
});

function createMockEnv(opts = {}) {
  const docListeners = new Map();
  const makeEl = (id = '', tag = 'div') => {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    let htmlVal = '';
    const el = {
      id,
      tagName: tag.toUpperCase(),
      hidden: false,
      scrollTop: 0,
      textContent: '',
      className: '',
      style: {},
      innerHtmlWrites: 0,
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (n, force) => {
          if (force === undefined) {
            if (classes.has(n)) { classes.delete(n); return false; }
            classes.add(n); return true;
          }
          if (force) classes.add(n);
          else classes.delete(n);
          return force;
        },
        contains: (n) => classes.has(n),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatch: (ev, payload = {}) => {
        (listeners.get(ev) || []).forEach((fn) => fn(payload));
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      click: () => el.dispatch('click'),
    };
    Object.defineProperty(el, 'innerHTML', {
      get: () => htmlVal,
      set: (v) => {
        htmlVal = String(v);
        el.innerHtmlWrites += 1;
      },
    });
    return el;
  };

  const els = {
    mobileBottomBar: makeEl('mobileBottomBar', 'nav'),
    mobPanelProgress: makeEl('mobPanelProgress', 'section'),
    mobPanelAssets: makeEl('mobPanelAssets', 'section'),
    mobPanelProfile: makeEl('mobPanelProfile', 'section'),
    mobFabAdd: makeEl('mobFabAdd', 'button'),
    mobActionSheet: makeEl('mobActionSheet', 'aside'),
    mobSheetHandle: makeEl('mobSheetHandle', 'div'),
    mobSheetBackdrop: makeEl('mobSheetBackdrop', 'div'),
    mobSheetBody: makeEl('mobSheetBody', 'div'),
    mobSheetClose: makeEl('mobSheetClose', 'button'),
    mobTabProgressBadge: makeEl('mobTabProgressBadge', 'span'),
    inspectorPanel: makeEl('inspectorPanel', 'aside'),
    inspBackdrop: makeEl('inspBackdrop', 'div'),
    queueBadge: Object.assign(makeEl('queueBadge', 'span'), { textContent: '3' }),
    modeBadge: Object.assign(makeEl('modeBadge', 'span'), { textContent: '网页订阅模式 · 零API' }),
    accountPill: Object.assign(makeEl('accountPill', 'span'), { textContent: '账号 A /u/0' }),
    costPill: Object.assign(makeEl('costPill', 'span'), { textContent: '预估 $0.00' }),
    saveIndicator: Object.assign(makeEl('saveIndicator', 'span'), { textContent: '已自动保存' }),
    btnToggleStudioR18: makeEl('btnToggleStudioR18', 'button'),
  };

  const tabEls = EXPECTED_TABS.map((t) => {
    const el = makeEl(t.id, 'button');
    el.setAttribute('data-mob-tab', t.tab);
    return el;
  });

  const store = new Map(Object.entries(opts.initialStorage || {}));
  const localStorageMock = opts.withLocalStorage
    ? {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
        _store: store,
      }
    : undefined;

  const bodyEl = makeEl('body', 'body');
  const applyViewportCalls = [];

  const sandbox = {
    console,
    setTimeout: () => 0,
    setInterval: () => 0,
    clearInterval: () => {},
    NODE_META: {
      script: { label: '剧本/分镜', color: '#8b5cf6' },
      image: { label: '图像节点', color: '#6366f1' },
      video: { label: '视频节点', color: '#06b6d4' },
      audio: { label: '音频节点', color: '#10b981' },
      compose: { label: '视频合成', color: '#f43f5e' },
      character_card: { label: '角色卡', color: '#f472b6' },
    },
    mediaCache: {},
    selectedIds: new Set(),
    state: {
      viewport: { x: 10, y: 20, zoom: 1 },
      nodes: [
        { id: 's1', type: 'script', title: '分镜', data: { shots: [{}, {}, {}] } },
        { id: 'c1', type: 'character_card', title: '<img src=x onerror=alert(1)>', data: { slotTag: '林默', locked: true, imageUrl: 'javascript:alert(1)' } },
        { id: 'i1', type: 'image', title: '关键帧 01', data: { generated: true, ratio: '16:9' } },
        { id: 'v1', type: 'video', title: '视频 01', data: { generated: false, stale: true, duration: 4 } },
        { id: 'a1', type: 'audio', title: '配音 01', data: { generated: true, mode: 'TTS' } },
        { id: 'm1', type: 'compose', title: '合成 01', data: {} },
      ],
      edges: [{ id: 'e1', from: 'i1', to: 'v1' }, { id: 'e2', from: 'v1', to: 'm1' }],
    },
    applyViewport: () => {
      applyViewportCalls.push(Object.assign({}, sandbox.state.viewport));
    },
    renderInspector: () => {},
    openMobileInspectorDrawer: () => {
      els.inspectorPanel.classList.remove('collapsed');
      els.inspectorPanel.classList.add('mobile-open');
      els.inspBackdrop.classList.add('open');
    },
    closeMobileInspectorDrawer: () => {
      els.inspectorPanel.classList.remove('mobile-open');
      els.inspBackdrop.classList.remove('open');
    },
    window: { innerWidth: 390 },
    document: {
      readyState: 'complete',
      body: bodyEl,
      getElementById: (id) => els[id] || null,
      querySelector: () => null,
      querySelectorAll: (sel) => (sel.includes('[data-mob-tab]') ? tabEls : []),
      addEventListener: (ev, fn) => {
        if (!docListeners.has(ev)) docListeners.set(ev, []);
        docListeners.get(ev).push(fn);
      },
      dispatch: (ev, payload = {}) => {
        (docListeners.get(ev) || []).forEach((fn) => fn(payload));
      },
    },
  };
  if (localStorageMock) sandbox.localStorage = localStorageMock;
  sandbox.window.document = sandbox.document;
  sandbox.window.openMobileInspectorDrawer = sandbox.openMobileInspectorDrawer;
  sandbox.window.closeMobileInspectorDrawer = sandbox.closeMobileInspectorDrawer;
  return { sandbox, els, tabEls, bodyEl, localStorageMock, applyViewportCalls };
}

test('r71: explicit FEATURE_MAP covers >=45 unique entries, all HTML targets, and renders all mobile surfaces', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf-8');
  const js = fs.readFileSync(JS_PATH, 'utf-8');

  // Verify no hand-written scattered lists outside FEATURE_MAP
  assert.doesNotMatch(js, /const\s+PALETTE_ITEMS\s*=\s*\[/, 'PALETTE_ITEMS must be derived from FEATURE_MAP');
  assert.doesNotMatch(js, /const\s+TOOLBAR_GROUPS\s*=\s*\[/, 'TOOLBAR_GROUPS must be derived from FEATURE_MAP');
  assert.doesNotMatch(js, /const\s+PROFILE_ACTIONS\s*=\s*\[/, 'PROFILE_ACTIONS must be derived from FEATURE_MAP');

  const paletteBlock = html.match(/<aside class="palette">([\s\S]*?)<\/aside>/);
  assert.ok(paletteBlock, 'palette must exist in HTML');
  const htmlPaletteTypes = [...paletteBlock[1].matchAll(/data-add="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(htmlPaletteTypes, EXPECTED_PALETTE_TYPES, 'palette node types should match expected list');

  const toolbarBlock = html.match(/<div class="toolbar-group"[\s\S]*?<\/header>/);
  assert.ok(toolbarBlock, 'toolbar-group must exist in HTML');
  const htmlToolbarIds = [...toolbarBlock[0].matchAll(/<button[^>]*id="(btn[^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(htmlToolbarIds, EXPECTED_TOOLBAR_BUTTON_IDS, 'toolbar button ids should match expected 37 buttons');

  const { sandbox, els } = createMockEnv();
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox, { filename: 'canvas/mvp-mobile-tabs.js' });
  const api = sandbox.window.ReelNodeMobileTabs;
  const featureMap = api.FEATURE_MAP;

  assert.ok(Array.isArray(featureMap), 'FEATURE_MAP must be an array');
  assert.ok(featureMap.length >= 45, `FEATURE_MAP must have >=45 entries, got ${featureMap.length}`);

  const seenIds = new Set();
  const mappedAddTypes = new Set();
  const mappedTargetIds = new Set();
  for (const f of featureMap) {
    assert.ok(typeof f.feature_id === 'string' && f.feature_id.trim().length > 0, 'feature_id must be non-empty string');
    assert.ok(!seenIds.has(f.feature_id), `duplicate feature_id: ${f.feature_id}`);
    seenIds.add(f.feature_id);
    assert.ok(typeof f.label === 'string' && f.label.trim().length > 0, `missing label on ${f.feature_id}`);
    assert.ok(typeof f.group === 'string' && f.group.trim().length > 0, `missing group on ${f.feature_id}`);
    const hasTarget = typeof f.targetId === 'string' && f.targetId.length > 0;
    const hasAddType = typeof f.addType === 'string' && f.addType.length > 0;
    assert.ok(hasTarget !== hasAddType, `${f.feature_id} must define exactly one of targetId or addType`);
    if (hasTarget) {
      assert.ok(html.includes(`id="${f.targetId}"`), `targetId "${f.targetId}" (${f.feature_id}) not found in reelnode-mvp.html`);
      mappedTargetIds.add(f.targetId);
    }
    if (hasAddType) {
      assert.ok(htmlPaletteTypes.includes(f.addType), `addType "${f.addType}" (${f.feature_id}) not found in palette`);
      mappedAddTypes.add(f.addType);
    }
  }

  for (const type of htmlPaletteTypes) {
    assert.ok(mappedAddTypes.has(type), `FEATURE_MAP missing palette addType ${type}`);
  }
  for (const id of htmlToolbarIds) {
    assert.ok(mappedTargetIds.has(id), `FEATURE_MAP missing topbar toolbar targetId ${id}`);
  }
  for (const sysId of ['modeBadge', 'accountPill', 'costPill', 'btnToggleStudioR18']) {
    assert.ok(mappedTargetIds.has(sysId), `FEATURE_MAP missing system targetId ${sysId}`);
  }

  // Render all 3 surfaces and confirm every feature_id appears in at least one surface
  api.renderActionSheet();
  api.renderProfilePanel(true);
  api.renderAssetsPanel(true);
  const combinedHtml = [els.mobSheetBody.innerHTML, els.mobPanelProfile.innerHTML, els.mobPanelAssets.innerHTML].join('\n');
  for (const f of featureMap) {
    assert.ok(combinedHtml.includes(`data-feature-id="${f.feature_id}"`), `feature_id ${f.feature_id} not rendered in any mobile surface`);
  }
});

test('r71: CSS hides mobile UI on desktop, shows on <=768px with safe-area, unified 78vh drawers, >=44px targets & >=8px spacing', () => {
  const rawCss = fs.readFileSync(CSS_PATH, 'utf-8');
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const desktopSection = css.split('@media (max-width: 768px)')[0];
  assert.ok(desktopSection.includes('.mob-panel'), 'desktop must hide .mob-panel');
  assert.ok(desktopSection.includes('.mob-fab-add'), 'desktop must hide .mob-fab-add');
  assert.ok(desktopSection.includes('.mob-action-sheet'), 'desktop must hide .mob-action-sheet');
  assert.ok(desktopSection.includes('display: none'), 'desktop block must set display: none');

  assert.ok(css.includes('@media (max-width: 768px)'), 'must define <=768px mobile media query');
  assert.ok(css.includes('safe-area-inset-bottom'), 'must handle safe-area-inset-bottom');
  assert.ok(css.includes('.topbar .toolbar-group') && css.includes('display: none !important'), 'must simplify mobile topbar by hiding toolbar-group');

  const nodeBlock = css.slice(css.indexOf('.node {'), css.indexOf('.inspector {'));
  assert.ok(nodeBlock.includes('min-height: 40px'), 'mobile node controls must have >=40px height');
  assert.ok(!nodeBlock.includes('transform: scale'), 'must not transform scale nodes');

  const mobileSection = css.split('@media (max-width: 768px)')[1] || '';

  // Helper to extract declaration block for exact selector
  const getBlock = (selectorRe) => {
    const m = mobileSection.match(new RegExp(selectorRe.source + '\\s*\\{([^}]*)\\}'));
    assert.ok(m, `missing CSS rule matching ${selectorRe}`);
    return m[1];
  };
  const assertMinPx = (block, prop, min, label) => {
    const m = block.match(new RegExp(`${prop}:\\s*(\\d+)px`));
    assert.ok(m, `${label} must declare ${prop} in px`);
    assert.ok(Number(m[1]) >= min, `${label} ${prop} (${m[1]}px) must be >= ${min}px`);
  };

  // Z-index stacking & drawer lock
  const tabZ = Number((getBlock(/#mobileBottomBar\.mobile-bottom-bar/).match(/z-index:\s*(\d+)/) || [])[1]);
  const inspZ = Number((getBlock(/\.inspector\.mobile-open/).match(/z-index:\s*(\d+)/) || [])[1]);
  const sheetZ = Number((getBlock(/\.mob-action-sheet/).match(/z-index:\s*(\d+)/) || [])[1]);
  assert.ok(tabZ > 0 && inspZ > tabZ, `inspector z-index (${inspZ}) must exceed bottom tab bar z-index (${tabZ})`);
  assert.ok(sheetZ > inspZ, `action sheet z-index (${sheetZ}) must exceed inspector z-index (${inspZ})`);
  assert.ok(getBlock(/body\.mob-drawer-open #mobileBottomBar\.mobile-bottom-bar/).includes('pointer-events: none'), 'bottom tabs must be unclickable when drawer is open');

  // Unified bottom drawer spec: handle, max-height 78vh, internal scroll, safe-area
  const handleBlock = getBlock(/\.mob-drawer-handle,\s*\.insp-drawer-handle/);
  assert.ok(handleBlock.includes('display: block'), 'unified drawer handle must be visible on mobile');
  const sheetBlock = getBlock(/\.mob-action-sheet/);
  assert.ok(sheetBlock.includes('max-height: 78vh'), 'FAB sheet must use max-height: 78vh');
  assert.ok(sheetBlock.includes('safe-area-inset-bottom'), 'FAB sheet must respect safe-area-inset-bottom');
  assert.ok(getBlock(/\.mob-sheet-body/).includes('overflow-y: auto'), 'FAB sheet body must scroll internally');
  const inspBlock = getBlock(/\.inspector/);
  assert.ok(inspBlock.includes('max-height: 78vh'), 'inspector drawer must use max-height: 78vh');
  assert.ok(inspBlock.includes('safe-area-inset-bottom'), 'inspector drawer must respect safe-area-inset-bottom');
  assert.ok(getBlock(/\.inspector \.insp-body/).includes('overflow-y: auto'), 'inspector body must scroll internally');

  // 44px touch targets & >=8px spacing
  assertMinPx(getBlock(/#mobileBottomBar\.mobile-bottom-bar/), 'gap', 8, 'bottom tab bar');
  assertMinPx(getBlock(/\.mob-tab-btn/), 'min-height', 44, '.mob-tab-btn');
  assertMinPx(getBlock(/\.mob-tab-btn/), 'min-width', 44, '.mob-tab-btn');
  assertMinPx(getBlock(/\.mob-fab-add/), 'min-height', 44, '.mob-fab-add');
  assertMinPx(getBlock(/\.mob-fab-add/), 'min-width', 44, '.mob-fab-add');
  assertMinPx(getBlock(/\.mob-sheet-grid/), 'gap', 8, '.mob-sheet-grid');
  assertMinPx(getBlock(/\.mob-sheet-item/), 'min-height', 44, '.mob-sheet-item');
  assertMinPx(getBlock(/\.mob-sheet-item/), 'min-width', 44, '.mob-sheet-item');
  assertMinPx(getBlock(/\.mob-sheet-close/), 'min-height', 44, '.mob-sheet-close');
  assertMinPx(getBlock(/\.mob-sheet-close/), 'min-width', 44, '.mob-sheet-close');
  assertMinPx(getBlock(/\.mob-filter-bar/), 'gap', 8, '.mob-filter-bar');
  assertMinPx(getBlock(/\.mob-filter-chip/), 'min-height', 44, '.mob-filter-chip');
  assertMinPx(getBlock(/\.mob-filter-chip/), 'min-width', 44, '.mob-filter-chip');
  assertMinPx(getBlock(/\.mob-card-list/), 'gap', 8, '.mob-card-list');
  assertMinPx(getBlock(/\.mob-item-card/), 'min-height', 44, '.mob-item-card');
  assertMinPx(getBlock(/\.mob-item-card/), 'min-width', 44, '.mob-item-card');
  assertMinPx(getBlock(/\.insp-tabs/), 'gap', 8, '.insp-tabs');
  assertMinPx(getBlock(/\.insp-tab/), 'min-height', 44, '.insp-tab');
  assertMinPx(getBlock(/\.insp-tab/), 'min-width', 44, '.insp-tab');
  assertMinPx(getBlock(/\.inspector \.btn,\s*\.inspector \.btn-sm,\s*\.inspector \.node-icon-btn/), 'min-height', 44, 'inspector drawer buttons');
  assertMinPx(getBlock(/\.inspector \.btn,\s*\.inspector \.btn-sm,\s*\.inspector \.node-icon-btn/), 'min-width', 44, 'inspector drawer buttons');
  assertMinPx(getBlock(/\.mob-panel-action-btn/), 'min-height', 44, '.mob-panel-action-btn');
  assertMinPx(getBlock(/\.mob-panel-action-btn/), 'min-width', 44, '.mob-panel-action-btn');
  assertMinPx(getBlock(/\.mob-list-btn/), 'min-height', 44, '.mob-list-btn');
  assertMinPx(getBlock(/\.mob-list-btn/), 'min-width', 44, '.mob-list-btn');
});

test('r71: runtime VM smoke test verifies honest stats, XSS escaping, honest thumbnails, and tab switching', () => {
  const js = fs.readFileSync(JS_PATH, 'utf-8');
  const { sandbox, els } = createMockEnv();
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox, { filename: 'canvas/mvp-mobile-tabs.js' });

  const api = sandbox.window.ReelNodeMobileTabs;
  assert.ok(api, 'ReelNodeMobileTabs API must be exposed');

  const stats = api.computeStats();
  assert.equal(stats.totalNodes, 6);
  assert.equal(stats.totalEdges, 2);
  assert.equal(stats.shotCount, 3);
  assert.equal(stats.generatedCount, 2);
  assert.equal(stats.pendingCount, 2);
  assert.equal(stats.staleCount, 1);
  assert.equal(stats.queueCount, 3);

  api.switchTab('assets');
  assert.equal(els.mobPanelAssets.hidden, false);
  assert.equal(els.mobPanelProgress.hidden, true);
  assert.ok(els.mobPanelAssets.innerHTML.includes('&lt;img src=x onerror=alert(1)&gt;'), 'must escape XSS in node titles');
  assert.ok(!els.mobPanelAssets.innerHTML.includes('javascript:alert(1)'), 'must block unsafe thumbnail URLs');
  assert.ok(els.mobPanelAssets.innerHTML.includes('mob-thumb-placeholder'), 'must show honest placeholder when no valid thumbnail exists');

  api.switchTab('progress');
  assert.equal(els.mobPanelProgress.hidden, false);
  assert.equal(els.mobPanelAssets.hidden, true);
  assert.ok(els.mobPanelProgress.innerHTML.includes('STALE'), 'progress panel must surface STALE status');
  assert.equal(els.mobTabProgressBadge.textContent, '1', 'progress badge must reflect STALE count');

  api.switchTab('profile');
  assert.ok(els.mobPanelProfile.innerHTML.includes('网页订阅模式 · 零API'));
  assert.ok(els.mobPanelProfile.innerHTML.includes('账号 A /u/0'));
  assert.ok(els.mobPanelProfile.innerHTML.includes('btnToggleStudioR18'), 'profile panel must include Studio R18 proxy when button exists');

  // Honest fallback when state is unavailable
  sandbox.state = null;
  delete els.queueBadge;
  const emptyStats = api.computeStats();
  assert.equal(emptyStats.hasState, false);
  assert.equal(emptyStats.totalNodes, null);
  assert.equal(emptyStats.queueCount, null);
  api.renderProgressPanel();
  assert.ok(els.mobPanelProgress.innerHTML.includes('—'), 'must honestly show — when state cannot be read');
});

test('r71: independent per-tab nav stacks preserve scroll/filter/viewport/selection/sheet, handle reselect, Esc, and minimal localStorage', () => {
  const js = fs.readFileSync(JS_PATH, 'utf-8');
  const { sandbox, els, bodyEl, localStorageMock } = createMockEnv({ withLocalStorage: true });
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox, { filename: 'canvas/mvp-mobile-tabs.js' });
  const api = sandbox.window.ReelNodeMobileTabs;

  // Canvas: adjust viewport, select node, open FAB sheet
  sandbox.state.viewport = { x: 120, y: -40, zoom: 1.35 };
  sandbox.selectedIds = new Set(['i1']);
  api.openSheet();
  assert.equal(els.mobActionSheet.classList.contains('open'), true);
  assert.equal(bodyEl.classList.contains('mob-drawer-open'), true, 'opening sheet must lock bottom tab bar');
  assert.equal(els.mobileBottomBar.getAttribute('aria-hidden'), 'true');
  assert.deepEqual([...api.getTabState('canvas').stack], ['sheet']);

  // Switch to Progress, scroll down
  api.switchTab('progress');
  assert.equal(els.mobActionSheet.classList.contains('open'), false, 'sheet hides when leaving canvas');
  assert.equal(bodyEl.classList.contains('mob-drawer-open'), false, 'tab bar unlocked on progress');
  assert.deepEqual([...api.getTabState('canvas').stack], ['sheet'], 'canvas stack must survive tab switch');
  const progressWritesBefore = els.mobPanelProgress.innerHtmlWrites;
  els.mobPanelProgress.scrollTop = 320;

  // Switch to Assets, set filter & scroll down
  api.switchTab('assets');
  api.setAssetFilter('character');
  const assetsWritesBefore = els.mobPanelAssets.innerHtmlWrites;
  els.mobPanelAssets.scrollTop = 180;

  // Switch to Profile, scroll down
  api.switchTab('profile');
  const profileWritesBefore = els.mobPanelProfile.innerHtmlWrites;
  els.mobPanelProfile.scrollTop = 240;

  // Mutate canvas viewport/selection while away, then return to canvas
  sandbox.state.viewport = { x: 0, y: 0, zoom: 0.5 };
  sandbox.selectedIds = new Set(['s1']);
  api.switchTab('canvas');
  assert.deepEqual({ ...sandbox.state.viewport }, { x: 120, y: -40, zoom: 1.35 }, 'canvas viewport must restore');
  assert.equal(sandbox.selectedIds.has('i1'), true, 'canvas selection must restore');
  assert.equal(els.mobActionSheet.classList.contains('open'), true, 'canvas open sheet must restore');
  assert.equal(bodyEl.classList.contains('mob-drawer-open'), true);

  // Reselect current tab (canvas) closes open sheet and pops stack
  api.switchTab('canvas');
  assert.equal(els.mobActionSheet.classList.contains('open'), false, 'reselecting active tab must close sheet');
  assert.deepEqual([...api.getTabState('canvas').stack], []);
  assert.equal(bodyEl.classList.contains('mob-drawer-open'), false);

  // Open inspector & close with Escape
  sandbox.window.openMobileInspectorDrawer();
  assert.equal(els.inspectorPanel.classList.contains('mobile-open'), true);
  assert.equal(bodyEl.classList.contains('mob-drawer-open'), true);
  assert.deepEqual([...api.getTabState('canvas').stack], ['inspector']);
  sandbox.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(els.inspectorPanel.classList.contains('mobile-open'), false, 'Escape must close inspector drawer');
  assert.equal(bodyEl.classList.contains('mob-drawer-open'), false);

  // Open sheet & close with handle click
  api.openSheet();
  els.mobSheetHandle.dispatch('click');
  assert.equal(els.mobActionSheet.classList.contains('open'), false, 'sheet handle click must close sheet');

  // Return to Progress / Assets / Profile: DOM preserved (not rewritten), scrollTop & filter restored
  api.switchTab('progress');
  assert.equal(els.mobPanelProgress.innerHtmlWrites, progressWritesBefore, 'progress DOM must not be destroyed on tab switch');
  assert.equal(els.mobPanelProgress.scrollTop, 320, 'progress scrollTop must restore');

  // Reselect Progress resets scrollTop to 0
  api.switchTab('progress');
  assert.equal(els.mobPanelProgress.scrollTop, 0, 'reselecting progress must scroll back to top');

  api.switchTab('assets');
  assert.equal(els.mobPanelAssets.innerHtmlWrites, assetsWritesBefore, 'assets DOM must not be destroyed on tab switch');
  assert.equal(els.mobPanelAssets.scrollTop, 180, 'assets scrollTop must restore');
  assert.equal(api.getTabState('assets').filter, 'character', 'assets filter must restore');

  api.switchTab('profile');
  assert.equal(els.mobPanelProfile.innerHtmlWrites, profileWritesBefore, 'profile DOM must not be destroyed on tab switch');
  assert.equal(els.mobPanelProfile.scrollTop, 240, 'profile scrollTop must restore');

  // localStorage strictly holds ONLY activeTab and assetFilter (no sensitive data)
  assert.equal(localStorageMock._store.size, 1);
  const rawPrefs = localStorageMock.getItem(api.MOBILE_PREFS_KEY);
  const parsedPrefs = JSON.parse(rawPrefs);
  assert.deepEqual(Object.keys(parsedPrefs).sort(), ['activeTab', 'assetFilter']);
  assert.deepEqual(parsedPrefs, { activeTab: 'profile', assetFilter: 'character' });

  // Fresh boot restores activeTab & assetFilter from localStorage
  const env2 = createMockEnv({
    withLocalStorage: true,
    initialStorage: { [api.MOBILE_PREFS_KEY]: JSON.stringify({ activeTab: 'assets', assetFilter: 'video' }) },
  });
  vm.createContext(env2.sandbox);
  vm.runInContext(js, env2.sandbox, { filename: 'canvas/mvp-mobile-tabs.js' });
  const api2 = env2.sandbox.window.ReelNodeMobileTabs;
  assert.equal(api2.getActiveTab(), 'assets');
  assert.equal(api2.getTabState('assets').filter, 'video');
  assert.equal(env2.els.mobPanelAssets.hidden, false);
});
