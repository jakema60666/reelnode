/* ReelNode Q5 — Dual View (Canvas ↔ Storyboard) & Style Preset Packs Controller
 * Works seamlessly both with backend HTTP APIs (/api/style-packs/*, /api/view-mode/order)
 * and in pure offline `file://` mode via localStorage persistence.
 */
'use strict';

(function initReelNodeDualViewAndStylePacks() {
  const LS_KEY = 'reelnode_q5_style_packs_v1';
  const STYLE_PACK_BLOCK_REGEX = /\s*\[\[STYLE_PACK:[\s\S]*?\]\]\s*/gi;

  let BUILTIN_STYLE_PACKS = [
    {
      id: 'neon_cyber_dark',
      name: '霓虹赛博暗调',
      nameEn: 'Neon Cyber Dark',
      artStyle: '赛博朋克写实电影',
      colorPalette: ['#090d16', '#1b264f', '#00f0ff', '#ff2a85', '#7b2cbf'],
      lightingMood: '潮湿暗夜霓虹反光 + 青品双色轮廓光',
      texture: '变形宽银幕光斑、细腻雨雾颗粒、高反差暗部',
      aspectHint: '2.39:1 / 16:9',
      negativePrompt: 'low contrast, flat lighting, pastel daylight, washed out colors, blurry text',
      promptTag: 'cyberpunk-neon-dark',
      promptDesc: 'dark cyberpunk cinema, wet asphalt reflecting cyan and magenta neon, anamorphic lens flare, subtle rain mist, deep shadows, crisp rim light',
      isBuiltin: true,
    },
    {
      id: 'shinkai_clear_anime',
      name: '新海诚清透日系',
      nameEn: 'Shinkai Clear Anime',
      artStyle: '高细节日系剧场版动画',
      colorPalette: ['#1d3557', '#457b9d', '#7cc6fe', '#ffd166', '#ff9f68'],
      lightingMood: '通透逆光云隙丁达尔效应 + 夕暮金橙过渡',
      texture: '锐利干净赛璐璐边缘、清澈积雨云层次、微光尘埃',
      aspectHint: '16:9',
      negativePrompt: 'muddy colors, heavy film grain, dark horror shadow, distorted proportions, photoreal skin pores',
      promptTag: 'shinkai-clear-anime',
      promptDesc: 'makoto shinkai inspired anime feature film, crystalline cumulus clouds, god rays through skylight, vibrant azure to amber dusk gradient, crisp cel shading, floating luminous dust',
      isBuiltin: true,
    },
    {
      id: 'retro_hk_film',
      name: '复古港片胶片',
      nameEn: 'Retro HK Film',
      artStyle: '90年代王家卫风香港电影',
      colorPalette: ['#10201b', '#264d42', '#d97706', '#b91c1c', '#f3e2c7'],
      lightingMood: '琥珀暖黄钨丝灯混搭墨绿冷影',
      texture: '35mm 柯达胶片粗颗粒、轻微光晕溢色、慢门拖影感',
      aspectHint: '4:3 / 1.85:1',
      negativePrompt: 'clean digital render, neon cyan cyber, glossy plastic, sharp HDR, modern sterile lighting',
      promptTag: 'retro-hk-35mm',
      promptDesc: '1990s Hong Kong cinema 35mm film aesthetic, warm tungsten amber and deep emerald green shadows, Kodak film grain, soft halation glow, nostalgic moody atmosphere',
      isBuiltin: true,
    },
    {
      id: 'ink_gongbi_china',
      name: '水墨国风工笔',
      nameEn: 'Ink Gongbi China',
      artStyle: '宋代美学工笔重彩水墨动画',
      colorPalette: ['#1f2421', '#4a5759', '#94a89a', '#d8c3a5', '#9e2a2b'],
      lightingMood: '薄雾散射天光 + 柔和留白晕染',
      texture: '宣纸纤维肌理、墨色干湿浓淡、细腻工笔勾线',
      aspectHint: '16:9 / 9:16',
      negativePrompt: '3D CGI plastic, neon glow, western comic ink, harsh specular highlights, oversaturated',
      promptTag: 'ink-gongbi-guofeng',
      promptDesc: 'traditional Chinese gongbi ink wash painting animation, Song dynasty muted mineral palette, textured xuan paper fibers, delicate brushwork outlines, misty atmospheric negative space',
      isBuiltin: true,
    },
    {
      id: 'gritty_realism_noir',
      name: '硬核写实悬疑',
      nameEn: 'Gritty Realism Thriller',
      artStyle: '写实犯罪悬疑电影摄影',
      colorPalette: ['#121619', '#2b343b', '#52606d', '#8c969e', '#b8860b'],
      lightingMood: '低压阴天顶光 + 局部冷硬侧光',
      texture: '去饱和自然肤质、手持纪实微颤感、轻微镜头暗角',
      aspectHint: '2.39:1 / 16:9',
      negativePrompt: 'anime, cartoon, glossy beauty filter, oversaturated neon, cheerful fairytale lighting',
      promptTag: 'gritty-realism-thriller',
      promptDesc: 'gritty photorealistic thriller cinematography, desaturated slate and muted ochre tones, overcast top-down ambient light with hard directional side shadows, natural skin texture, subtle vignette',
      isBuiltin: true,
    },
    {
      id: 'pixar_3d_render',
      name: '皮克斯 3D 渲染',
      nameEn: 'Pixar 3D Render',
      artStyle: '电影级风格化 3D 动画渲染',
      colorPalette: ['#22335c', '#3d7be8', '#ff6b6b', '#ffd93d', '#f8f5f0'],
      lightingMood: '明亮三点柔光 + 次表面散射通透肤感',
      texture: '细腻织物绒毛、柔和景深虚化、圆润精致材质',
      aspectHint: '16:9 / 2.39:1',
      negativePrompt: 'uncanny valley, harsh horror grain, flat 2D sketch, muddy monochrome, noisy low-poly',
      promptTag: 'pixar-3d-stylized',
      promptDesc: 'stylized 3D animated feature film look, expressive lighting with soft bounce fill, subsurface scattering skin, tactile micro-fabric textures, rich cinematic bokeh, clean polished shading',
      isBuiltin: true,
    },
    {
      id: 'bw_noir_detective',
      name: '黑白诺尔侦探',
      nameEn: 'B&W Noir Detective',
      artStyle: '经典黑白黑色电影 (Film Noir)',
      colorPalette: ['#050505', '#262626', '#666666', '#b3b3b3', '#f2f2f2'],
      lightingMood: '高反差硬光百叶窗条纹 + 深沉剪影',
      texture: '黑白银盐颗粒、锐利阴影切割、雾气光束',
      aspectHint: '4:3 / 2.39:1',
      negativePrompt: 'color, rainbow, soft pastel, flat even lighting, modern glossy digital',
      promptTag: 'bw-film-noir',
      promptDesc: 'classic black and white film noir cinematography, dramatic chiaroscuro contrast, Venetian blind shadow stripes, silver gelatin film grain, smoky volumetric streetlamp beams',
      isBuiltin: true,
    },
    {
      id: 'warm_gold_storybook',
      name: '暖金治愈绘本',
      nameEn: 'Warm Gold Storybook',
      artStyle: '水彩与彩铅融合治愈插画风',
      colorPalette: ['#4a3728', '#8d6346', '#e09f3e', '#f4d58d', '#fff3e2'],
      lightingMood: '午后黄金时刻暖阳 + 柔光漫射',
      texture: '水彩晕染纸纹、手绘彩铅笔触、温润边缘',
      aspectHint: '16:9 / 4:5',
      negativePrompt: 'cold metallic, dark horror, harsh neon, sterile CGI, sharp cyberpunk edges',
      promptTag: 'warm-gold-storybook',
      promptDesc: 'warm golden hour storybook illustration, soft watercolor wash blended with colored pencil strokes, cold-press cotton paper texture, cozy sunlit ambience, gentle nostalgic palette',
      isBuiltin: true,
    },
  ];

  const SHOT_SIZE_OPTIONS = ['ECU', 'CU', 'MCU', 'MS', 'LS'];

  const q5 = {
    viewMode: 'canvas', // 'canvas' | 'storyboard'
    offlineMode: false,
    projectId: 'default',
    customPacks: [],
    projectStylePackId: null,
    shotOverrides: {},
    viewOrder: [],
    selectedShotId: '',
    previewBasePrompt:
      '雨夜高架桥下霓虹倒映, [[IDENTITY_LOCK: 左眼泪痣; 利落短发]], [[OUTFIT: 黑色风衣 v1]], [[LIGHTING: key=rembrandt_left; rim=cyan_back]]',
    statusMsg: '',
    statusIsError: false,
    staleStyleCount: 0,
    defaultStylePackId: 'guoman_3d_default',
  };

  function updateStylePill() {
    const pill = document.getElementById('stylePackPill');
    if (!pill) return;
    const pack = getPackById(q5.projectStylePackId) || getPackById(q5.defaultStylePackId);
    const isDefault = !q5.projectStylePackId;
    let label = `画风：${pack ? pack.name : '国漫3D默认'}${isDefault ? '（默认）' : ''}`;
    if (q5.staleStyleCount > 0) label += ` · ⚠${q5.staleStyleCount}个产物画风已过期`;
    pill.textContent = label;
    pill.title = q5.staleStyleCount > 0
      ? '换画风后旧产物已标 style_changed 过期，点开选择是否重生（不自动重生）'
      : '画风：项目级风格包，派发时实时注入；未选走默认漫剧包兜底';
  }

  async function refreshStaleStyleCount() {
    try {
      const data = await apiJson(`/api/bridge/jobs?projectId=${encodeURIComponent(q5.projectId)}`);
      if (data && data.ok) q5.staleStyleCount = Number(data.staleStyleCount) || 0;
    } catch (_) {}
    updateStylePill();
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeId(raw, fallback) {
    const s = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64);
    return s || fallback || 'custom_style';
  }

  function getAllPacks() {
    return BUILTIN_STYLE_PACKS.concat(q5.customPacks || []);
  }

  function getPackById(id) {
    if (!id) return null;
    return getAllPacks().find((p) => p.id === id) || null;
  }

  function stripStylePackBlock(prompt) {
    return String(prompt ?? '')
      .replace(STYLE_PACK_BLOCK_REGEX, ' ')
      .replace(/,\s*,+/g, ',')
      .replace(/\s+,/g, ',')
      .replace(/^\s*,\s*|\s*,\s*$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function buildStylePackFragment(pack) {
    if (!pack) return '';
    const palette = Array.isArray(pack.colorPalette) ? pack.colorPalette.join('/') : '';
    const parts = [
      `id=${pack.id}`,
      `name=${pack.name}`,
      `art=${pack.artStyle}`,
      palette ? `palette=${palette}` : '',
      pack.lightingMood ? `lighting=${pack.lightingMood}` : '',
      pack.texture ? `texture=${pack.texture}` : '',
      pack.promptDesc ? `desc=${pack.promptDesc}` : '',
    ].filter(Boolean);
    return `[[STYLE_PACK: ${parts.join('; ')} ]]`;
  }

  function composeStylePackPrompt(basePrompt, pack) {
    const cleaned = stripStylePackBlock(basePrompt);
    if (!pack) return cleaned;
    const frag = buildStylePackFragment(pack);
    return cleaned ? `${cleaned}, ${frag}` : frag;
  }

  function saveLocalStore() {
    try {
      localStorage.setItem(
        LS_KEY,
        JSON.stringify({
          projectId: q5.projectId,
          customPacks: q5.customPacks,
          projectStylePackId: q5.projectStylePackId,
          shotOverrides: q5.shotOverrides,
          viewOrder: q5.viewOrder,
        }),
      );
    } catch (_) {}
  }

  function loadLocalStore() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return;
      if (Array.isArray(raw.customPacks)) q5.customPacks = raw.customPacks;
      if (raw.projectStylePackId) q5.projectStylePackId = String(raw.projectStylePackId);
      if (raw.shotOverrides && typeof raw.shotOverrides === 'object') q5.shotOverrides = raw.shotOverrides;
      if (Array.isArray(raw.viewOrder)) q5.viewOrder = raw.viewOrder.map(String);
    } catch (_) {}
  }

  function getApiBase(opts = {}) {
    const input = document.getElementById('sseBackendUrl');
    const raw = input && input.value ? input.value.trim() : '';
    const loopbackIpv4 = ['127', '0', '0', '1'].join('.');
    const reject = (msg) => {
      if (!opts.silent && typeof toast === 'function') toast(`⚠ ${msg}`);
      if (opts.throwOnReject) {
        const err = new Error(`NON_LOOPBACK_BACKEND_REJECTED: ${msg}`);
        err.code = 'NON_LOOPBACK_BACKEND_REJECTED';
        throw err;
      }
      return '';
    };
    const isLoop = (val) => {
      if (typeof window !== 'undefined' && typeof window.isLoopbackOrigin === 'function') {
        return window.isLoopbackOrigin(val);
      }
      try {
        const u = new URL(String(val || '').trim());
        return (u.protocol === 'http:' || u.protocol === 'https:')
          && [loopbackIpv4, 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase());
      } catch {
        return false;
      }
    };
    if (raw) {
      if (typeof window !== 'undefined' && typeof window.getSafeLocalBackendBase === 'function') {
        return window.getSafeLocalBackendBase({
          rawBase: raw,
          allowEmpty: true,
          silent: Boolean(opts.silent),
          throwOnReject: Boolean(opts.throwOnReject),
        });
      }
      if (!isLoop(raw)) {
        return reject(`已拒绝非本机 loopback 后端地址（仅允许 localhost / ${loopbackIpv4} / ::1）`);
      }
      return raw.replace(/\/+$/, '');
    }
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      const origin = (typeof location.origin === 'string' && location.origin !== 'null') ? location.origin : '';
      if (origin && !isLoop(origin)) {
        return reject(`已拒绝非本机 loopback 来源（仅允许 localhost / ${loopbackIpv4} / ::1）`);
      }
      return '';
    }
    return '';
  }

  async function apiJson(path, options) {
    const base = getApiBase({ throwOnReject: true });
    if (location.protocol === 'file:' && !base) {
      throw new Error('offline');
    }
    const url = `${base}${path}`;
    const res = await fetch(url, options);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        if (j && j.error) msg = j.error;
      } catch (_) {}
      throw new Error(msg);
    }
    return res.json();
  }

  function getLiveState() {
    if (typeof state !== 'undefined' && state && Array.isArray(state.nodes)) {
      return state;
    }
    return { nodes: [], edges: [] };
  }

  function resolveEffectivePack(shotId) {
    const ov = shotId && q5.shotOverrides[shotId];
    if (ov && ov.stylePackId) {
      const p = getPackById(ov.stylePackId);
      if (p) return { source: 'shot', pack: p };
    }
    if (q5.projectStylePackId) {
      const p = getPackById(q5.projectStylePackId);
      if (p) return { source: 'project', pack: p };
    }
    return { source: 'none', pack: null };
  }

  function extractShotsFromCanvas() {
    const st = getLiveState();
    const nodes = Array.isArray(st.nodes) ? st.nodes : [];
    const edges = Array.isArray(st.edges) ? st.edges : [];
    const edgeCounts = {};
    edges.forEach((e) => {
      if (e.from) edgeCounts[e.from] = (edgeCounts[e.from] || 0) + 1;
      if (e.to) edgeCounts[e.to] = (edgeCounts[e.to] || 0) + 1;
    });

    const scriptNodes = nodes.filter((n) => n && n.type === 'script');
    const shotNodes = nodes.filter((n) => n && (n.type === 'script' || n.type === 'image' || n.type === 'video'));
    const pool = scriptNodes.length >= 2 ? scriptNodes : (shotNodes.length > 0 ? shotNodes : nodes);
    const orderMap = {};
    q5.viewOrder.forEach((id, idx) => {
      orderMap[String(id)] = idx;
    });

    const mapped = pool.map((n, idx) => {
      const data = n.data && typeof n.data === 'object' ? n.data : {};
      const id = String(n.id);
      const rank = Object.prototype.hasOwnProperty.call(orderMap, id)
        ? orderMap[id]
        : (Number.isFinite(Number(n.order)) ? Number(n.order) : idx);
      const promptText = String(data.prompt || n.prompt || data.text || '');
      const lightMatch = promptText.match(/\[\[LIGHTING:\s*([^\]|;]+)/i);
      const outfitMatch = promptText.match(/\[\[OUTFIT:\s*([^\]|;]+)/i);
      const eff = resolveEffectivePack(id);
      return {
        id,
        node: n,
        title: String(n.title || data.title || data.name || `分镜 #${idx + 1}`),
        dialogue: String(data.text ?? data.dialogue ?? data.script ?? ''),
        shotSize: String(data.shotSize || 'MS'),
        cameraMove: String(data.cameraMove || 'push'),
        x: Number.isFinite(Number(n.x)) ? Math.round(Number(n.x)) : 0,
        y: Number.isFinite(Number(n.y)) ? Math.round(Number(n.y)) : 0,
        edgeCount: edgeCounts[id] || 0,
        rank,
        rawIdx: idx,
        stylePack: eff.pack,
        styleSource: eff.source,
        lightingBadge: lightMatch ? lightMatch[1].trim() : '',
        wardrobeBadge: outfitMatch ? outfitMatch[1].trim() : '',
      };
    });

    mapped.sort((a, b) => (a.rank - b.rank) || (a.rawIdx - b.rawIdx));
    return mapped.map((s, idx) => ({ ...s, order: idx, shotIndex: idx + 1 }));
  }

  function applyNodePatch(shotId, patch) {
    const st = getLiveState();
    const target = (st.nodes || []).find((n) => String(n.id) === String(shotId));
    if (!target) return;
    const origX = target.x;
    const origY = target.y;
    if (!target.data || typeof target.data !== 'object') target.data = {};
    if (patch.title !== undefined) {
      target.title = patch.title;
      target.data.title = patch.title;
    }
    if (patch.dialogue !== undefined) {
      target.data.text = patch.dialogue;
    }
    if (patch.shotSize !== undefined) {
      target.data.shotSize = patch.shotSize;
    }
    // Preserve canvas coordinates strictly
    target.x = origX;
    target.y = origY;
    if (typeof saveState === 'function') {
      try { saveState(); } catch (_) {}
    }
  }

  async function persistViewOrder(orderedIds) {
    q5.viewOrder = orderedIds.slice();
    const st = getLiveState();
    (st.nodes || []).forEach((n) => {
      const idx = q5.viewOrder.indexOf(String(n.id));
      if (idx !== -1) {
        n.order = idx;
        n.shotIndex = idx + 1;
      }
    });
    saveLocalStore();
    if (!q5.offlineMode) {
      try {
        await apiJson('/api/view-mode/order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: q5.projectId, order: q5.viewOrder }),
        });
      } catch (_) {
        q5.offlineMode = true;
      }
    }
  }

  async function syncFromBackend() {
    try {
      const data = await apiJson(`/api/style-packs/state?projectId=${encodeURIComponent(q5.projectId)}`);
      if (data && data.ok) {
        q5.offlineMode = false;
        if (Array.isArray(data.builtinPacks) && data.builtinPacks.length) BUILTIN_STYLE_PACKS = data.builtinPacks;
        if (data.defaultStylePackId) q5.defaultStylePackId = data.defaultStylePackId;
        if (Array.isArray(data.customPacks)) q5.customPacks = data.customPacks;
        q5.projectStylePackId = data.projectStylePackId || null;
        if (data.shotOverrides && typeof data.shotOverrides === 'object') q5.shotOverrides = data.shotOverrides;
        if (Array.isArray(data.viewOrder)) q5.viewOrder = data.viewOrder;
        saveLocalStore();
        updateStylePill();
        refreshStaleStyleCount();
        return;
      }
    } catch (_) {
      q5.offlineMode = true;
      loadLocalStore();
      updateStylePill();
    }
  }

  function renderStoryboardView() {
    const host = document.getElementById('storyboardView');
    if (!host) return;
    const shots = extractShotsFromCanvas();
    const st = getLiveState();
    const projPack = getPackById(q5.projectStylePackId);

    const cardsHtml = shots.length
      ? shots
          .map((shot, idx) => {
            const palette = (shot.stylePack && shot.stylePack.colorPalette) || ['#1e293b', '#334155', '#6366f1', '#38bdf8', '#0f172a'];
            const swatchHtml = palette.map((c) => `<span style="background:${esc(c)}"></span>`).join('');
            const bgGrad = `linear-gradient(135deg, ${esc(palette[0])} 0%, ${esc(palette[1] || palette[0])} 60%, ${esc(palette[2] || '#1e1b4b')} 100%)`;
            const sizeOpts = SHOT_SIZE_OPTIONS.map(
              (sz) => `<option value="${sz}"${shot.shotSize === sz ? ' selected' : ''}>${sz}</option>`,
            ).join('');
            const badges = [];
            if (shot.stylePack) {
              const srcTag = shot.styleSource === 'shot' ? '覆盖' : '项目';
              badges.push(`<span class="dv-badge dv-badge-style">风格: ${esc(shot.stylePack.name)} · ${srcTag}</span>`);
            }
            if (shot.lightingBadge) {
              badges.push(`<span class="dv-badge dv-badge-light">灯光: ${esc(shot.lightingBadge)}</span>`);
            }
            if (shot.wardrobeBadge) {
              badges.push(`<span class="dv-badge dv-badge-wardrobe">造型: ${esc(shot.wardrobeBadge)}</span>`);
            }
            if (!badges.length) {
              badges.push(`<span class="dv-badge">连线: ${shot.edgeCount}</span>`);
            }

            return `
              <article class="dv-shot-card" data-shot-id="${esc(shot.id)}" data-shot-order="${idx}">
                <div class="dv-shot-thumb" style="background:${bgGrad}">
                  <div class="dv-shot-swatch-bar">${swatchHtml}</div>
                  <span class="dv-shot-index">镜 #${shot.shotIndex}</span>
                  <span class="dv-shot-coord">(${shot.x}, ${shot.y})</span>
                  <div class="dv-shot-badges">${badges.join('')}</div>
                </div>
                <div class="dv-shot-body">
                  <div class="dv-shot-row">
                    <input class="dv-shot-input" data-edit="title" value="${esc(shot.title)}" placeholder="分镜标题" />
                    <select class="dv-shot-select" data-edit="shotSize" aria-label="景别">${sizeOpts}</select>
                  </div>
                  <textarea class="dv-shot-textarea" data-edit="dialogue" placeholder="台词 / 画面描述...">${esc(shot.dialogue)}</textarea>
                </div>
                <div class="dv-shot-footer">
                  <div class="dv-order-btns">
                    <button type="button" class="btn btn-sm" data-move="up" ${idx === 0 ? 'disabled' : ''} title="上移镜序">↑ 上移</button>
                    <button type="button" class="btn btn-sm" data-move="down" ${idx === shots.length - 1 ? 'disabled' : ''} title="下移镜序">↓ 下移</button>
                  </div>
                  <button type="button" class="btn btn-sm" data-open-style-shot="${esc(shot.id)}">风格包</button>
                </div>
              </article>
            `;
          })
          .join('')
      : `<div class="dv-empty">当前画布暂无分镜节点，切回「画布视图」添加节点后会自动同步到这里。</div>`;

    host.innerHTML = `
      <div class="dv-sb-toolbar">
        <div class="dv-sb-title">
          <span>故事板视图（与画布同源）</span>
          <span class="dv-sb-meta">${shots.length} 镜 · ${(st.nodes || []).length} 画布节点 · ${(st.edges || []).length} 连线${projPack ? ` · 项目风格：${esc(projPack.name)}` : ''}</span>
        </div>
        <div class="dv-sb-actions">
          <button type="button" class="btn btn-sm" id="dvBtnOpenStylePacks">🎨 风格预设包</button>
          <button type="button" class="btn btn-sm btn-primary" id="dvBtnBackCanvas">← 返回画布视图</button>
        </div>
      </div>
      <div class="dv-sb-scroll">
        <div class="dv-sb-grid" id="dvStoryboardGrid">${cardsHtml}</div>
      </div>
    `;

    const backBtn = document.getElementById('dvBtnBackCanvas');
    if (backBtn) backBtn.addEventListener('click', () => setViewMode('canvas'));
    const spBtn = document.getElementById('dvBtnOpenStylePacks');
    if (spBtn) spBtn.addEventListener('click', () => openStylePacksModal());

    host.querySelectorAll('.dv-shot-card').forEach((card) => {
      const sid = card.getAttribute('data-shot-id');
      const titleInput = card.querySelector('[data-edit="title"]');
      const sizeSelect = card.querySelector('[data-edit="shotSize"]');
      const dlgInput = card.querySelector('[data-edit="dialogue"]');
      const upBtn = card.querySelector('[data-move="up"]');
      const downBtn = card.querySelector('[data-move="down"]');
      const styleBtn = card.querySelector('[data-open-style-shot]');

      if (titleInput) {
        titleInput.addEventListener('change', () => applyNodePatch(sid, { title: titleInput.value }));
      }
      if (sizeSelect) {
        sizeSelect.addEventListener('change', () => applyNodePatch(sid, { shotSize: sizeSelect.value }));
      }
      if (dlgInput) {
        dlgInput.addEventListener('change', () => applyNodePatch(sid, { dialogue: dlgInput.value }));
      }
      if (upBtn) {
        upBtn.addEventListener('click', async () => {
          const ordered = shots.map((s) => s.id);
          const idx = ordered.indexOf(sid);
          if (idx > 0) {
            const tmp = ordered[idx - 1];
            ordered[idx - 1] = ordered[idx];
            ordered[idx] = tmp;
            await persistViewOrder(ordered);
            renderStoryboardView();
            if (typeof toast === 'function') toast(`已上移分镜（镜 #${idx}）`);
          }
        });
      }
      if (downBtn) {
        downBtn.addEventListener('click', async () => {
          const ordered = shots.map((s) => s.id);
          const idx = ordered.indexOf(sid);
          if (idx !== -1 && idx < ordered.length - 1) {
            const tmp = ordered[idx + 1];
            ordered[idx + 1] = ordered[idx];
            ordered[idx] = tmp;
            await persistViewOrder(ordered);
            renderStoryboardView();
            if (typeof toast === 'function') toast(`已下移分镜（镜 #${idx + 2}）`);
          }
        });
      }
      if (styleBtn) {
        styleBtn.addEventListener('click', () => {
          q5.selectedShotId = sid;
          openStylePacksModal();
        });
      }
    });
  }

  function setViewMode(mode) {
    q5.viewMode = mode === 'storyboard' ? 'storyboard' : 'canvas';
    const sb = document.getElementById('storyboardView');
    const btnC = document.getElementById('btnViewCanvas');
    const btnS = document.getElementById('btnViewStoryboard');
    if (btnC) btnC.classList.toggle('is-active', q5.viewMode === 'canvas');
    if (btnS) btnS.classList.toggle('is-active', q5.viewMode === 'storyboard');
    if (sb) sb.hidden = q5.viewMode !== 'storyboard';
    if (q5.viewMode === 'storyboard') {
      renderStoryboardView();
    } else if (typeof renderAll === 'function') {
      try { renderAll(); } catch (_) {}
    }
  }

  function setStatus(msg, isError) {
    q5.statusMsg = msg || '';
    q5.statusIsError = Boolean(isError);
  }

  async function applyPackProject(packId) {
    const pack = getPackById(packId);
    if (!pack) {
      setStatus(`未找到风格包: ${packId}`, true);
      renderStylePacksModal();
      return;
    }
    q5.projectStylePackId = pack.id;
    saveLocalStore();
    if (!q5.offlineMode) {
      try {
        await apiJson('/api/style-packs/apply-project', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: q5.projectId,
            packId: pack.id,
            basePrompt: q5.previewBasePrompt,
          }),
        });
      } catch (_) {
        q5.offlineMode = true;
      }
    }
    setStatus(`已将「${pack.name}」应用到整个项目，旧产物将标画风过期（不自动重生）`);
    updateStylePill();
    refreshStaleStyleCount();
    if (q5.viewMode === 'storyboard') renderStoryboardView();
    renderStylePacksModal();
  }

  async function applyPackShot(shotId, packId) {
    const sid = shotId || q5.selectedShotId;
    if (!sid) {
      setStatus('请先选择一个分镜再执行单镜覆盖', true);
      renderStylePacksModal();
      return;
    }
    const pack = getPackById(packId);
    if (!pack) return;
    const composed = composeStylePackPrompt(q5.previewBasePrompt, pack);
    q5.shotOverrides[sid] = {
      shotId: sid,
      stylePackId: pack.id,
      stylePackName: pack.name,
      basePrompt: stripStylePackBlock(q5.previewBasePrompt),
      fragment: buildStylePackFragment(pack),
      composedPrompt: composed,
    };
    saveLocalStore();
    if (!q5.offlineMode) {
      try {
        await apiJson('/api/style-packs/apply-shot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: q5.projectId,
            shotId: sid,
            packId: pack.id,
            basePrompt: q5.previewBasePrompt,
          }),
        });
      } catch (_) {
        q5.offlineMode = true;
      }
    }
    setStatus(`已将「${pack.name}」覆盖应用到分镜 ${sid}`);
    if (q5.viewMode === 'storyboard') renderStoryboardView();
    renderStylePacksModal();
  }

  async function clearPack(scope) {
    if (scope === 'shot') {
      const sid = q5.selectedShotId;
      if (!sid) return;
      delete q5.shotOverrides[sid];
      saveLocalStore();
      if (!q5.offlineMode) {
        try {
          await apiJson('/api/style-packs/clear', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId: q5.projectId, scope: 'shot', shotId: sid }),
          });
        } catch (_) {
          q5.offlineMode = true;
        }
      }
      setStatus(`已清除分镜 ${sid} 的风格覆盖`);
    } else {
      q5.projectStylePackId = null;
      saveLocalStore();
      if (!q5.offlineMode) {
        try {
          await apiJson('/api/style-packs/clear', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId: q5.projectId, scope: 'project' }),
          });
        } catch (_) {
          q5.offlineMode = true;
        }
      }
      setStatus('已清除项目级风格预设包，派发将用默认漫剧包兜底');
      updateStylePill();
      refreshStaleStyleCount();
    }
    if (q5.viewMode === 'storyboard') renderStoryboardView();
    renderStylePacksModal();
  }

  async function saveCustomFromForm(form) {
    const name = form.querySelector('#spCustomName').value.trim();
    const artStyle = form.querySelector('#spCustomArt').value.trim();
    const paletteRaw = form.querySelector('#spCustomPalette').value.trim();
    const lightingMood = form.querySelector('#spCustomLight').value.trim();
    const texture = form.querySelector('#spCustomTexture').value.trim();
    const aspectHint = form.querySelector('#spCustomAspect').value.trim() || '16:9';
    const negativePrompt = form.querySelector('#spCustomNeg').value.trim();

    if (!name || !artStyle) {
      setStatus('自定义风格包必须填写「名称」与「画风」', true);
      renderStylePacksModal();
      return;
    }
    const palette = paletteRaw
      ? paletteRaw.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
      : ['#0f172a', '#1e3a8a', '#38bdf8', '#f59e0b', '#f8fafc'];
    const invalidHex = palette.find((c) => !/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(c));
    if (invalidHex) {
      setStatus(`色板 hex 格式无效: ${invalidHex}`, true);
      renderStylePacksModal();
      return;
    }

    const id = `custom_${sanitizeId(name, 'pack')}_${q5.customPacks.length + 1}`;
    const pack = {
      id,
      name,
      nameEn: name,
      artStyle,
      colorPalette: palette,
      lightingMood: lightingMood || '自然电影柔光',
      texture: texture || '细腻电影胶片颗粒',
      aspectHint,
      negativePrompt,
      promptTag: sanitizeId(name, 'custom'),
      promptDesc: `${artStyle}, palette ${palette.join('/')}, lighting: ${lightingMood || '自然柔光'}, texture: ${texture || '胶片颗粒'}`,
      isBuiltin: false,
      createdAt: new Date().toISOString(),
    };

    q5.customPacks.push(pack);
    saveLocalStore();
    if (!q5.offlineMode) {
      try {
        await apiJson('/api/style-packs/custom', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: q5.projectId, ...pack }),
        });
      } catch (_) {
        q5.offlineMode = true;
      }
    }
    setStatus(`已保存自定义风格包「${pack.name}」`);
    renderStylePacksModal();
  }

  function renderStylePacksModal() {
    const modal = document.getElementById('stylePacksModal');
    if (!modal) return;
    const shots = extractShotsFromCanvas();
    if (!q5.selectedShotId && shots.length > 0) q5.selectedShotId = shots[0].id;

    const allPacks = getAllPacks();
    const eff = resolveEffectivePack(q5.selectedShotId);
    const composedPreview = composeStylePackPrompt(q5.previewBasePrompt, eff.pack);

    const hasLight = /\[\[LIGHTING:/i.test(composedPreview);
    const hasId = /\[\[IDENTITY_LOCK:/i.test(composedPreview);
    const hasOutfit = /\[\[OUTFIT:/i.test(composedPreview);
    const hasStyle = /\[\[STYLE_PACK:/i.test(composedPreview);

    const shotOptions = shots.length
      ? shots
          .map(
            (s) =>
              `<option value="${esc(s.id)}"${s.id === q5.selectedShotId ? ' selected' : ''}>镜 #${s.shotIndex} · ${esc(s.title)}</option>`,
          )
          .join('')
      : `<option value="shot_demo_1">默认分镜 (shot_demo_1)</option>`;

    const packCards = allPacks
      .map((p) => {
        const isProj = q5.projectStylePackId === p.id;
        const isShot = q5.selectedShotId && q5.shotOverrides[q5.selectedShotId]?.stylePackId === p.id;
        const swatch = (p.colorPalette || []).map((c) => `<span style="background:${esc(c)}"></span>`).join('');
        const pal = p.colorPalette || ['#1e293b', '#334155', '#38bdf8'];
        const thumbBg = p.thumbnail
          ? `background-image:url(${esc(p.thumbnail)})`
          : `background:linear-gradient(135deg, ${esc(pal[0])} 0%, ${esc(pal[1] || pal[0])} 55%, ${esc(pal[2] || pal[0])} 100%)`;
        const rangeText = p.ranges
          ? `光比1:${p.ranges.lightRatio[0]}–1:${p.ranges.lightRatio[1]} · 色温${p.ranges.colorTempK[0]}–${p.ranges.colorTempK[1]}K · 饱和${p.ranges.saturation[0]}–${p.ranges.saturation[1]}`
          : '';
        return `
          <div class="sp-pack-card${isProj ? ' is-project-active' : ''}${isShot ? ' is-shot-active' : ''}" data-pack-id="${esc(p.id)}">
            <div class="sp-pack-thumb" style="${thumbBg}" aria-hidden="true"><span>${esc(p.name)}</span></div>
            <div class="sp-swatch-strip">${swatch}</div>
            <div class="sp-pack-content">
              <div class="sp-pack-name-row">
                <span class="sp-pack-name">${esc(p.name)}</span>
                <span class="sp-pack-tag${p.isBuiltin ? '' : ' is-custom'}">${p.isBuiltin ? '内置' : '自定义'}</span>
                ${p.track ? `<span class="sp-pack-tag">${esc(p.track)}</span>` : ''}
                ${p.id === q5.defaultStylePackId ? '<span class="sp-pack-tag is-active">默认兜底</span>' : ''}
              </div>
              <div class="sp-pack-meta">
                <div><strong>画风：</strong>${esc(p.artStyle)}</div>
                <div><strong>光影：</strong>${esc(p.lightingMood)}</div>
                <div><strong>质感：</strong>${esc(p.texture)}</div>
                <div><strong>画幅：</strong>${esc(p.aspectHint)}</div>
                ${rangeText ? `<div><strong>区间：</strong>${esc(rangeText)}</div>` : ''}
              </div>
              ${isProj ? '<span class="sp-pack-tag is-active">项目当前生效</span>' : ''}
              ${isShot ? '<span class="sp-pack-tag is-active">当前分镜覆盖</span>' : ''}
            </div>
            <div class="sp-pack-actions">
              <button type="button" class="btn btn-sm btn-primary" data-apply-project="${esc(p.id)}">应用到项目</button>
              <button type="button" class="btn btn-sm" data-apply-shot="${esc(p.id)}">应用到分镜</button>
            </div>
          </div>
        `;
      })
      .join('');

    modal.innerHTML = `
      <div class="sp-modal" role="dialog" aria-modal="true" aria-label="风格预设包">
        <div class="sp-header">
          <div class="sp-header-left">
            <h2 class="sp-title">🎨 风格预设包（${BUILTIN_STYLE_PACKS.length} 套内置 + ${q5.customPacks.length} 套自定义）</h2>
            <span class="sp-mode-badge${q5.offlineMode ? ' is-offline' : ''}">${q5.offlineMode ? '离线 localStorage' : '后端原子持久化'}</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <button type="button" class="btn btn-sm" id="spBtnClearProject">清除项目风格</button>
            <button type="button" class="btn btn-sm" id="spBtnClearShot">清除分镜覆盖</button>
            <button type="button" class="node-icon-btn" id="btnCloseStylePacks" aria-label="关闭">✕</button>
          </div>
        </div>
        ${q5.staleStyleCount > 0 ? `<div class="sp-stale-banner">⚠ ${q5.staleStyleCount} 个已派发产物画风已过期（style_changed）：换画风后旧产物不静默复用，请选择性重生，系统不会自动重生。</div>` : ''}
        <div class="sp-body">
          <div class="sp-col">
            <div class="sp-section-head">
              <h3 class="sp-section-title">成套风格预设库</h3>
              <div style="display:flex;align-items:center;gap:6px;">
                <span style="font-size:11px;color:#9fb2cc;">目标分镜：</span>
                <select class="sp-select" id="spTargetShotSelect" style="width:auto;min-width:160px;">${shotOptions}</select>
              </div>
            </div>
            <div class="sp-pack-grid" id="spPackGrid">${packCards}</div>
          </div>
          <div class="sp-col">
            <div class="sp-panel">
              <h3 class="sp-section-title">实时提示词合并预览（幂等共存）</h3>
              <div class="sp-marker-chips">
                <span class="dv-badge${hasStyle ? ' dv-badge-style' : ''}">[[STYLE_PACK]] ${hasStyle ? '✓' : '—'}</span>
                <span class="dv-badge${hasLight ? ' dv-badge-light' : ''}">[[LIGHTING]] ${hasLight ? '✓' : '—'}</span>
                <span class="dv-badge${hasId ? ' dv-badge-wardrobe' : ''}">[[IDENTITY_LOCK]] ${hasId ? '✓' : '—'}</span>
                <span class="dv-badge${hasOutfit ? ' dv-badge-wardrobe' : ''}">[[OUTFIT]] ${hasOutfit ? '✓' : '—'}</span>
              </div>
              <div class="sp-field">
                <label for="spBasePromptInput">基础提示词（可包含 Q3/Q4 标记）</label>
                <textarea class="sp-textarea" id="spBasePromptInput" rows="3">${esc(q5.previewBasePrompt)}</textarea>
              </div>
              <div class="sp-field">
                <label>合并后最终提示词（${eff.pack ? `当前生效：${esc(eff.pack.name)}` : '未应用风格包'}）</label>
                <div class="sp-preview-box" id="spComposedPreview">${esc(composedPreview)}</div>
              </div>
              <div class="sp-field">
                <label>派发注入预览（发送时拼，保存正文不含注入块）</label>
                <div class="sp-preview-box" id="spInjectionPreview">${esc(eff.pack ? `【画风·最高优先级】${eff.pack.name}：${eff.pack.promptDesc || eff.pack.artStyle}。\n${stripStylePackBlock(q5.previewBasePrompt)}\n【画风重申】全程保持「${eff.pack.name}」画风不漂移。\nNegative prompt: ${eff.pack.negativePrompt || ''}` : '未选画风：派发时用默认漫剧包兜底并 warning')}</div>
              </div>
              <div class="sp-status-msg${q5.statusIsError ? ' is-error' : ''}" id="spStatusMsg">${esc(q5.statusMsg)}</div>
            </div>
            <form class="sp-panel" id="spCustomForm">
              <h3 class="sp-section-title">保存为自定义风格包</h3>
              <div class="sp-row-2">
                <div class="sp-field">
                  <label for="spCustomName">风格包名称 *</label>
                  <input class="sp-input" id="spCustomName" placeholder="例如：暮蓝胶片雨巷" />
                </div>
                <div class="sp-field">
                  <label for="spCustomArt">画风 *</label>
                  <input class="sp-input" id="spCustomArt" placeholder="例如：写实电影感" />
                </div>
              </div>
              <div class="sp-field">
                <label for="spCustomPalette">色板 Hex（逗号分隔）</label>
                <input class="sp-input" id="spCustomPalette" value="#0f172a, #1d4ed8, #38bdf8, #f59e0b, #f8fafc" />
              </div>
              <div class="sp-row-2">
                <div class="sp-field">
                  <label for="spCustomLight">光影基调</label>
                  <input class="sp-input" id="spCustomLight" placeholder="冷暖对冲逆光" />
                </div>
                <div class="sp-field">
                  <label for="spCustomTexture">质感 / 颗粒 / 笔触</label>
                  <input class="sp-input" id="spCustomTexture" placeholder="35mm 轻微胶片颗粒" />
                </div>
              </div>
              <div class="sp-row-2">
                <div class="sp-field">
                  <label for="spCustomAspect">画幅建议</label>
                  <input class="sp-input" id="spCustomAspect" value="16:9" />
                </div>
                <div class="sp-field">
                  <label for="spCustomNeg">负向提示词</label>
                  <input class="sp-input" id="spCustomNeg" placeholder="low contrast, blurry" />
                </div>
              </div>
              <button type="submit" class="btn btn-primary" id="spBtnSaveCustom">保存自定义风格包</button>
            </form>
          </div>
        </div>
      </div>
    `;

    const closeBtn = document.getElementById('btnCloseStylePacks');
    if (closeBtn) closeBtn.addEventListener('click', closeStylePacksModal);
    const clearProjBtn = document.getElementById('spBtnClearProject');
    if (clearProjBtn) clearProjBtn.addEventListener('click', () => clearPack('project'));
    const clearShotBtn = document.getElementById('spBtnClearShot');
    if (clearShotBtn) clearShotBtn.addEventListener('click', () => clearPack('shot'));
    const shotSelect = document.getElementById('spTargetShotSelect');
    if (shotSelect) {
      shotSelect.addEventListener('change', () => {
        q5.selectedShotId = shotSelect.value;
        renderStylePacksModal();
      });
    }
    const baseInput = document.getElementById('spBasePromptInput');
    if (baseInput) {
      baseInput.addEventListener('input', () => {
        q5.previewBasePrompt = baseInput.value;
        const preview = document.getElementById('spComposedPreview');
        if (preview) {
          const curEff = resolveEffectivePack(q5.selectedShotId);
          preview.textContent = composeStylePackPrompt(q5.previewBasePrompt, curEff.pack);
        }
      });
    }
    modal.querySelectorAll('[data-apply-project]').forEach((btn) => {
      btn.addEventListener('click', () => applyPackProject(btn.getAttribute('data-apply-project')));
    });
    modal.querySelectorAll('[data-apply-shot]').forEach((btn) => {
      btn.addEventListener('click', () => applyPackShot(q5.selectedShotId, btn.getAttribute('data-apply-shot')));
    });
    const form = document.getElementById('spCustomForm');
    if (form) {
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        saveCustomFromForm(form);
      });
    }
  }

  async function openStylePacksModal() {
    const modal = document.getElementById('stylePacksModal');
    if (!modal) return;
    await syncFromBackend();
    renderStylePacksModal();
    modal.classList.add('open');
  }

  function closeStylePacksModal() {
    const modal = document.getElementById('stylePacksModal');
    if (modal) modal.classList.remove('open');
  }

  function bindGlobalTriggers() {
    const btnC = document.getElementById('btnViewCanvas');
    const btnS = document.getElementById('btnViewStoryboard');
    const btnSP = document.getElementById('btnStylePacks');
    const stylePill = document.getElementById('stylePackPill');
    if (stylePill) stylePill.addEventListener('click', openStylePacksModal);
    const modal = document.getElementById('stylePacksModal');

    if (btnC) btnC.addEventListener('click', () => setViewMode('canvas'));
    if (btnS) btnS.addEventListener('click', () => setViewMode('storyboard'));
    if (btnSP) btnSP.addEventListener('click', openStylePacksModal);
    if (modal) {
      modal.addEventListener('click', (ev) => {
        if (ev.target === modal) closeStylePacksModal();
      });
    }
    loadLocalStore();
    updateStylePill();
    syncFromBackend();
    window.ReelNodeQ5 = {
      setViewMode,
      openStylePacksModal,
      closeStylePacksModal,
      getState: () => ({
        viewMode: q5.viewMode,
        projectStylePackId: q5.projectStylePackId,
        customPacksCount: q5.customPacks.length,
        viewOrder: q5.viewOrder.slice(),
        offlineMode: q5.offlineMode,
        staleStyleCount: q5.staleStyleCount,
        builtinCount: BUILTIN_STYLE_PACKS.length,
      }),
      updateStylePill,
      BUILTIN_STYLE_PACKS,
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindGlobalTriggers);
  } else {
    bindGlobalTriggers();
  }
})();
