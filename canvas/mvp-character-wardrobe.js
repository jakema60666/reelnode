/**
 * ReelNode Q4 — Character Wardrobe Workbench Controller
 *
 * Supports dual mode:
 *   1. Online HTTP backend (`/api/wardrobe/*`, atomic JSON persistence)
 *   2. Offline / `file://` demo mode (`localStorage` full persistence)
 *
 * Features:
 *   - Character switcher tabs
 *   - Always-visible immutable signature traits lock bar (🔒)
 *   - Multi-outfit card list + create new outfit form
 *   - Structured outfit editor (clothing, hair, accessories, makeup, shoes, palette, extraPrompt)
 *   - Save as new immutable version + set active default outfit
 *   - Version history timeline with audit-preserving rollback (creates new revision)
 *   - Apply to target shot + live prompt preview coexisting with Q3 [[LIGHTING: ...]]
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'reelnode_q4_wardrobe_v1';
  const PROJECT_ID = 'default';
  const IDENTITY_LOCK_RE = /\[\[IDENTITY_LOCK:[\s\S]*?\]\]/gi;
  const OUTFIT_BLOCK_RE = /\[\[OUTFIT:[\s\S]*?\]\]/gi;
  const LIGHTING_BLOCK_RE = /\[\[LIGHTING:[\s\S]*?\]\]/gi;

  const CATEGORY_LABELS = {
    face: '五官骨相',
    hair: '发际线/发质',
    body: '身形比例',
    skin: '肤色',
    mark: '标志印记',
    style: '气质风格',
  };

  function deepClone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function shortTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function slugId(prefix, raw) {
    const cleaned = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    return cleaned || `${prefix}_${Date.now().toString(36)}`;
  }

  function parsePalette(val) {
    if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8);
    return String(val || '')
      .split(/[,，、;；\s]+/)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 8);
  }

  function summarizeFields(fields) {
    const parts = [];
    if (fields.clothing) parts.push(fields.clothing.slice(0, 26));
    if (fields.hair) parts.push(`发型:${fields.hair.slice(0, 14)}`);
    if (fields.accessories) parts.push(`配饰:${fields.accessories.slice(0, 14)}`);
    if (fields.makeup) parts.push(`妆容:${fields.makeup.slice(0, 14)}`);
    if (fields.shoes) parts.push(`鞋履:${fields.shoes.slice(0, 12)}`);
    if (Array.isArray(fields.palette) && fields.palette.length) {
      parts.push(`色调:${fields.palette.slice(0, 3).join('/')}`);
    }
    return parts.join(' · ') || '空造型快照';
  }

  function defaultDemoState() {
    const t0 = '2026-12-26T08:00:00.000Z';
    const t1 = '2026-12-26T09:15:00.000Z';
    const t2 = '2026-12-26T10:00:00.000Z';
    return {
      version: 1,
      projectId: PROJECT_ID,
      characters: {
        char_linwan: {
          characterId: 'char_linwan',
          name: '林晚',
          role: '女主 · 悬疑记者',
          activeOutfitId: 'outfit_rain_trench',
          activeVersion: 2,
          traits: [
            { id: 't_tear_mole', label: '左眼泪痣', category: 'mark', promptTag: '左眼下方小巧泪痣', locked: true },
            { id: 't_bone_face', label: '清冷鹅蛋脸骨相', category: 'face', promptTag: '东亚女性清冷鹅蛋脸，高挺鼻梁，下颌线清晰', locked: true },
            { id: 't_skin_tone', label: '冷白皮', category: 'skin', promptTag: '自然冷白肤色，细腻皮肤纹理', locked: true },
            { id: 't_body_ratio', label: '纤细高挑身形', category: 'body', promptTag: '168cm 纤细高挑比例，肩颈线条利落', locked: true },
          ],
          outfits: [
            {
              outfitId: 'outfit_daily',
              name: '常服',
              currentVersion: 1,
              latestVersion: 1,
              createdAt: t0,
              updatedAt: t0,
              fields: {
                clothing: '米白色针织开衫内搭深灰高领衫，直筒深蓝牛仔裤',
                hair: '黑色中长直发低马尾，留少量碎发',
                accessories: '银色细框眼镜，皮质复古腕表',
                makeup: '清透伪素颜淡妆，豆沙色哑光唇釉',
                shoes: '棕色系带乐福鞋',
                palette: ['#E8E1D5', '#3B4252', '#2B3A67'],
                extraPrompt: '日常新闻编辑部通勤感，衣料自然褶皱',
              },
              history: [
                {
                  version: 1,
                  note: '初版日常通勤造型',
                  createdAt: t0,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '米白色针织开衫内搭深灰高领衫，直筒深蓝牛仔裤',
                    hair: '黑色中长直发低马尾，留少量碎发',
                    accessories: '银色细框眼镜，皮质复古腕表',
                    makeup: '清透伪素颜淡妆，豆沙色哑光唇釉',
                    shoes: '棕色系带乐福鞋',
                    palette: ['#E8E1D5', '#3B4252', '#2B3A67'],
                    extraPrompt: '日常新闻编辑部通勤感，衣料自然褶皱',
                  },
                  summary: '米白色针织开衫内搭深灰高领衫 · 色调:#E8E1D5/#3B4252',
                },
              ],
            },
            {
              outfitId: 'outfit_rain_trench',
              name: '雨夜风衣',
              currentVersion: 2,
              latestVersion: 2,
              createdAt: t0,
              updatedAt: t2,
              fields: {
                clothing: '深炭灰防水双排扣长款风衣，内搭黑色高领针织，雨湿肩部反光',
                hair: '微湿黑色中长发披肩，发尾贴脸颊',
                accessories: '银色耳骨夹，黑色皮质斜挎采访包，透明长柄伞',
                makeup: '冷调电影妆，眼尾微晕染',
                shoes: '黑色切尔西防水短靴',
                palette: ['#1F242D', '#4A5568', '#94A3B8'],
                extraPrompt: '霓虹雨夜质感，布料被雨水打湿略微深色化',
              },
              history: [
                {
                  version: 1,
                  note: '初版雨夜风衣（偏浅灰）',
                  createdAt: t0,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '卡其灰长款风衣，内搭黑色高领针织',
                    hair: '黑色中长发披肩',
                    accessories: '黑色皮质斜挎采访包',
                    makeup: '自然淡妆',
                    shoes: '黑色短靴',
                    palette: ['#6B7280', '#1F2937'],
                    extraPrompt: '雨夜街头氛围',
                  },
                  summary: '卡其灰长款风衣，内搭黑色高领针织 · 色调:#6B7280/#1F2937',
                },
                {
                  version: 2,
                  note: '深化炭灰风衣并补充湿发与透明伞',
                  createdAt: t2,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '深炭灰防水双排扣长款风衣，内搭黑色高领针织，雨湿肩部反光',
                    hair: '微湿黑色中长发披肩，发尾贴脸颊',
                    accessories: '银色耳骨夹，黑色皮质斜挎采访包，透明长柄伞',
                    makeup: '冷调电影妆，眼尾微晕染',
                    shoes: '黑色切尔西防水短靴',
                    palette: ['#1F242D', '#4A5568', '#94A3B8'],
                    extraPrompt: '霓虹雨夜质感，布料被雨水打湿略微深色化',
                  },
                  summary: '深炭灰防水双排扣长款风衣 · 湿发 · 透明伞',
                },
              ],
            },
            {
              outfitId: 'outfit_gala_dress',
              name: '晚宴礼服',
              currentVersion: 1,
              latestVersion: 1,
              createdAt: t1,
              updatedAt: t1,
              fields: {
                clothing: '酒红色丝绒露肩修身长礼服，高开叉设计',
                hair: '优雅低盘发，两侧留S型法式刘海',
                accessories: '碎钻水滴耳坠，黑色丝绒手拿包',
                makeup: '复古红唇，微光大地眼影',
                shoes: '香槟金细带高跟凉鞋',
                palette: ['#5C162E', '#D4AF37', '#111827'],
                extraPrompt: '高级晚宴丝绒光泽与暗调奢华氛围',
              },
              history: [
                {
                  version: 1,
                  note: '初版酒红丝绒晚宴装',
                  createdAt: t1,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '酒红色丝绒露肩修身长礼服，高开叉设计',
                    hair: '优雅低盘发，两侧留S型法式刘海',
                    accessories: '碎钻水滴耳坠，黑色丝绒手拿包',
                    makeup: '复古红唇，微光大地眼影',
                    shoes: '香槟金细带高跟凉鞋',
                    palette: ['#5C162E', '#D4AF37', '#111827'],
                    extraPrompt: '高级晚宴丝绒光泽与暗调奢华氛围',
                  },
                  summary: '酒红色丝绒露肩修身长礼服 · 色调:#5C162E/#D4AF37',
                },
              ],
            },
          ],
          updatedAt: t2,
        },
        char_shenyan: {
          characterId: 'char_shenyan',
          name: '沈砚',
          role: '男主 · 刑警顾问',
          activeOutfitId: 'outfit_suit_black',
          activeVersion: 1,
          traits: [
            { id: 't_brow_scar', label: '右眉骨浅疤', category: 'mark', promptTag: '右眉骨处一道细长浅疤', locked: true },
            { id: 't_jawline', label: '硬朗下颌骨相', category: 'face', promptTag: '29岁东亚男性，立体眉骨，冷峻利落下颌线', locked: true },
            { id: 't_tall_frame', label: '宽肩修长身形', category: 'body', promptTag: '185cm 宽肩窄腰精干身形', locked: true },
          ],
          outfits: [
            {
              outfitId: 'outfit_suit_black',
              name: '黑色西装',
              currentVersion: 1,
              latestVersion: 1,
              createdAt: t0,
              updatedAt: t0,
              fields: {
                clothing: '剪裁合体的纯黑羊毛西装外套，炭灰衬衫解开第一颗扣子',
                hair: '利落黑色短碎发，额角微露',
                accessories: '钛金属机械腕表',
                makeup: '干净无妆感，轻微青茬下巴',
                shoes: '黑色牛津皮鞋',
                palette: ['#0F172A', '#334155', '#CBD5E1'],
                extraPrompt: '克制冷峻的现代都市刑侦质感',
              },
              history: [
                {
                  version: 1,
                  note: '初版黑色西装造型',
                  createdAt: t0,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '剪裁合体的纯黑羊毛西装外套，炭灰衬衫解开第一颗扣子',
                    hair: '利落黑色短碎发，额角微露',
                    accessories: '钛金属机械腕表',
                    makeup: '干净无妆感，轻微青茬下巴',
                    shoes: '黑色牛津皮鞋',
                    palette: ['#0F172A', '#334155', '#CBD5E1'],
                    extraPrompt: '克制冷峻的现代都市刑侦质感',
                  },
                  summary: '纯黑羊毛西装外套 · 炭灰衬衫',
                },
              ],
            },
            {
              outfitId: 'outfit_battle_damaged',
              name: '战损装',
              currentVersion: 1,
              latestVersion: 1,
              createdAt: t1,
              updatedAt: t1,
              fields: {
                clothing: '深色夹克肩部撕裂带灰尘，内搭白T恤渗出暗红血迹',
                hair: '凌乱汗湿黑色短发贴于额头',
                accessories: '左手手腕缠绕白色绷带',
                makeup: '颧骨擦伤与少量灰尘血污战损妆',
                shoes: '沾泥黑色战术靴',
                palette: ['#1C1917', '#7F1D1D', '#A8A29E'],
                extraPrompt: '高强度追逐搏斗后的真实疲惫与战损细节',
              },
              history: [
                {
                  version: 1,
                  note: '初版战损造型',
                  createdAt: t1,
                  rolledBackFrom: null,
                  fields: {
                    clothing: '深色夹克肩部撕裂带灰尘，内搭白T恤渗出暗红血迹',
                    hair: '凌乱汗湿黑色短发贴于额头',
                    accessories: '左手手腕缠绕白色绷带',
                    makeup: '颧骨擦伤与少量灰尘血污战损妆',
                    shoes: '沾泥黑色战术靴',
                    palette: ['#1C1917', '#7F1D1D', '#A8A29E'],
                    extraPrompt: '高强度追逐搏斗后的真实疲惫与战损细节',
                  },
                  summary: '深色夹克肩部撕裂 · 战损擦伤妆',
                },
              ],
            },
          ],
          updatedAt: t1,
        },
      },
      shotBindings: {},
      updatedAt: t2,
    };
  }

  function composePromptPreview(basePrompt, character, outfit, versionNum) {
    const original = String(basePrompt || '').trim();
    const cleaned = original
      .replace(IDENTITY_LOCK_RE, '')
      .replace(OUTFIT_BLOCK_RE, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    const lightingMatches = cleaned.match(LIGHTING_BLOCK_RE) || [];
    const baseWithoutLighting = cleaned.replace(LIGHTING_BLOCK_RE, '').trim();

    const lockedTraits = (character?.traits || []).filter((t) => t && t.locked !== false && (t.promptTag || t.label));
    const identityBlock = lockedTraits.length
      ? `[[IDENTITY_LOCK: ${character.name} | ${lockedTraits.map((t) => t.promptTag || t.label).join(', ')}]]`
      : '';

    let outfitBlock = '';
    if (outfit) {
      const snap = (outfit.history || []).find((s) => s.version === (versionNum || outfit.currentVersion))
        || (outfit.history || [])[outfit.history.length - 1];
      const fields = snap ? snap.fields : outfit.fields || {};
      const v = snap ? snap.version : outfit.currentVersion || 1;
      const parts = [`${outfit.name} v${v}`];
      if (fields.clothing) parts.push(`服装: ${fields.clothing}`);
      if (fields.hair) parts.push(`发型: ${fields.hair}`);
      if (fields.accessories) parts.push(`配饰: ${fields.accessories}`);
      if (fields.makeup) parts.push(`妆容: ${fields.makeup}`);
      if (fields.shoes) parts.push(`鞋履: ${fields.shoes}`);
      if (Array.isArray(fields.palette) && fields.palette.length) parts.push(`色调: ${fields.palette.join('/')}`);
      if (fields.extraPrompt) parts.push(fields.extraPrompt);
      outfitBlock = `[[OUTFIT: ${parts.join(' | ')}]]`;
    }

    const blocks = [];
    if (baseWithoutLighting) blocks.push(baseWithoutLighting);
    if (identityBlock) blocks.push(identityBlock);
    if (outfitBlock) blocks.push(outfitBlock);
    if (lightingMatches.length) blocks.push(lightingMatches.join('\n'));
    return blocks.join('\n').trim();
  }

  function highlightPreviewHtml(text) {
    return escHtml(text)
      .replace(/(\[\[IDENTITY_LOCK:[\s\S]*?\]\])/g, '<span class="cw-tag-id">$1</span>')
      .replace(/(\[\[OUTFIT:[\s\S]*?\]\])/g, '<span class="cw-tag-outfit">$1</span>')
      .replace(/(\[\[LIGHTING:[\s\S]*?\]\])/g, '<span class="cw-tag-lighting">$1</span>');
  }

  // Controller state
  const ui = {
    mode: location.protocol === 'file:' ? 'offline' : 'auto',
    data: null,
    selectedCharacterId: null,
    selectedOutfitId: null,
    selectedShotId: 'shot_01',
    basePromptSample: '雨夜霓虹巷口中景镜头，角色回眸看向镜头 [[LIGHTING: 主光: 伦勃朗光 | 轮廓光: 冷蓝轮廓光]]',
    showNewOutfitForm: false,
    statusMsg: '',
    statusError: false,
  };

  function loadLocalData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.characters && Object.keys(parsed.characters).length) {
          return parsed;
        }
      }
    } catch (_) {
      // ignore storage errors
    }
    const seeded = defaultDemoState();
    saveLocalData(seeded);
    return seeded;
  }

  function saveLocalData(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {
      // ignore storage errors
    }
  }

  async function apiRequest(url, options) {
    if (location.protocol === 'file:') throw new Error('offline-file-protocol');
    const res = await fetch(url, options);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function loadState() {
    if (location.protocol !== 'file:') {
      try {
        const out = await apiRequest(`/api/wardrobe/state?projectId=${encodeURIComponent(PROJECT_ID)}&seedDemo=1`);
        if (out && out.ok && out.characters && Object.keys(out.characters).length) {
          ui.mode = 'online';
          ui.data = {
            version: 1,
            projectId: out.projectId || PROJECT_ID,
            characters: out.characters,
            shotBindings: out.shotBindings || {},
            updatedAt: out.updatedAt || null,
          };
          saveLocalData(ui.data);
          ensureSelections();
          return;
        }
      } catch (_) {
        ui.mode = 'offline';
      }
    }
    ui.mode = 'offline';
    ui.data = loadLocalData();
    ensureSelections();
  }

  function ensureSelections() {
    const charIds = Object.keys(ui.data?.characters || {});
    if (!ui.selectedCharacterId || !ui.data.characters[ui.selectedCharacterId]) {
      ui.selectedCharacterId = charIds[0] || null;
    }
    const ch = getCurrentChar();
    if (ch) {
      const hasOutfit = ch.outfits.some((o) => o.outfitId === ui.selectedOutfitId);
      if (!hasOutfit) {
        ui.selectedOutfitId = ch.activeOutfitId || (ch.outfits[0]?.outfitId ?? null);
      }
    } else {
      ui.selectedOutfitId = null;
    }
  }

  function getCurrentChar() {
    return ui.data?.characters?.[ui.selectedCharacterId] || null;
  }

  function getCurrentOutfit() {
    const ch = getCurrentChar();
    if (!ch) return null;
    return ch.outfits.find((o) => o.outfitId === ui.selectedOutfitId) || ch.outfits[0] || null;
  }

  function setStatus(msg, isError) {
    ui.statusMsg = msg || '';
    ui.statusError = Boolean(isError);
  }

  function getEditorFieldsFromDom(root) {
    return {
      clothing: root.querySelector('#cwFieldClothing')?.value.trim() || '',
      hair: root.querySelector('#cwFieldHair')?.value.trim() || '',
      accessories: root.querySelector('#cwFieldAccessories')?.value.trim() || '',
      makeup: root.querySelector('#cwFieldMakeup')?.value.trim() || '',
      shoes: root.querySelector('#cwFieldShoes')?.value.trim() || '',
      palette: parsePalette(root.querySelector('#cwFieldPalette')?.value || ''),
      extraPrompt: root.querySelector('#cwFieldExtra')?.value.trim() || '',
    };
  }

  function getAvailableShotIds() {
    const defaults = ['shot_01', 'shot_02', 'shot_03', 'shot_04'];
    const bound = Object.keys(ui.data?.shotBindings || {});
    return Array.from(new Set([...defaults, ...bound]));
  }

  function render() {
    const modal = document.getElementById('characterWardrobeModal');
    if (!modal) return;
    ensureSelections();

    const ch = getCurrentChar();
    const outfit = getCurrentOutfit();
    const chars = Object.values(ui.data?.characters || {});
    const shots = getAvailableShotIds();
    const activePreview = composePromptPreview(ui.basePromptSample, ch, outfit, outfit?.currentVersion);

    const charTabsHtml = chars.map((c) => `
      <button type="button" class="cw-char-tab ${c.characterId === ui.selectedCharacterId ? 'is-active' : ''}" data-cw-char="${escHtml(c.characterId)}">
        ${escHtml(c.name)}
      </button>
    `).join('');

    const traitsHtml = (ch?.traits || []).map((t) => `
      <span class="cw-trait-chip" title="${escHtml(t.promptTag)}">
        <span aria-hidden="true">${t.locked !== false ? '🔒' : '🔓'}</span>
        <span>${escHtml(t.label)}</span>
        <span class="cw-trait-cat">${escHtml(CATEGORY_LABELS[t.category] || t.category)}</span>
      </span>
    `).join('');

    const outfitsHtml = (ch?.outfits || []).map((o) => {
      const isActive = ch.activeOutfitId === o.outfitId;
      const isSelected = outfit && outfit.outfitId === o.outfitId;
      const swatches = (o.fields?.palette || []).slice(0, 5).map((hex) => (
        `<span class="cw-swatch" style="background:${escHtml(hex)}" title="${escHtml(hex)}"></span>`
      )).join('');
      return `
        <div class="cw-outfit-card ${isSelected ? 'is-selected' : ''}" data-cw-outfit="${escHtml(o.outfitId)}">
          <div class="cw-outfit-card-top">
            <span class="cw-outfit-name">${escHtml(o.name)}</span>
            <span class="cw-badges">
              ${isActive ? '<span class="cw-pill cw-pill-active">当前造型</span>' : ''}
              <span class="cw-pill">v${Number(o.currentVersion || 1)}</span>
            </span>
          </div>
          <div class="cw-outfit-summary">${escHtml(summarizeFields(o.fields || {}))}</div>
          ${swatches ? `<div class="cw-swatches">${swatches}</div>` : ''}
        </div>
      `;
    }).join('');

    const historyItems = (outfit?.history || []).slice().sort((a, b) => b.version - a.version);
    const historyHtml = historyItems.map((snap) => {
      const isCurrent = outfit && snap.version === outfit.currentVersion;
      return `
        <div class="cw-history-item ${isCurrent ? 'is-current' : ''}">
          <div class="cw-history-top">
            <span class="cw-history-ver">v${snap.version} ${isCurrent ? '<span class="cw-pill cw-pill-active">当前</span>' : ''} ${snap.rolledBackFrom ? `<span class="cw-pill">自 v${snap.rolledBackFrom} 回退</span>` : ''}</span>
            ${!isCurrent ? `<button type="button" class="cw-btn cw-btn-sm cw-btn-amber" data-cw-rollback="${snap.version}">回退至此版本</button>` : ''}
          </div>
          <div class="cw-history-note">${escHtml(snap.note || '')}</div>
          <div class="cw-history-summary">${escHtml(snap.summary || summarizeFields(snap.fields || {}))}</div>
          <div class="cw-history-time">${escHtml(shortTime(snap.createdAt))}</div>
        </div>
      `;
    }).join('');

    const shotOptionsHtml = shots.map((sid) => {
      const b = ui.data?.shotBindings?.[sid];
      const suffix = b ? `（已绑 ${b.characterName}·${b.outfitName} v${b.version}）` : '';
      return `<option value="${escHtml(sid)}" ${sid === ui.selectedShotId ? 'selected' : ''}>${escHtml(sid)}${escHtml(suffix)}</option>`;
    }).join('');

    const f = outfit?.fields || { clothing: '', hair: '', accessories: '', makeup: '', shoes: '', palette: [], extraPrompt: '' };

    modal.innerHTML = `
      <div class="modal cw-modal" role="dialog" aria-modal="true" aria-label="角色造型室">
        <div class="cw-header">
          <div class="cw-header-left">
            <h2 class="cw-title">角色造型室 <span style="font-size:11px;font-weight:500;color:#94a3b8;">Q4</span></h2>
            <div class="cw-char-tabs">${charTabsHtml}</div>
          </div>
          <div class="cw-header-right">
            <span class="cw-mode-badge ${ui.mode === 'offline' ? 'is-offline' : ''}">${ui.mode === 'offline' ? '离线演示 · localStorage' : '在线同步 · 原子落盘'}</span>
            <button type="button" class="cw-close-btn" id="cwBtnClose" aria-label="关闭">×</button>
          </div>
        </div>

        <div class="cw-traits-bar">
          <div class="cw-traits-head">
            <div class="cw-traits-label">🔒 不可变签名特征清单（换装始终保留辨识度锚点）</div>
            <div class="cw-traits-sub">${escHtml(ch?.role || '')} · 已锁定 ${(ch?.traits || []).filter((t) => t.locked !== false).length} 项</div>
          </div>
          <div class="cw-traits-list">${traitsHtml || '<span class="cw-traits-sub">暂无签名特征，请在下方添加</span>'}</div>
          <div class="cw-trait-add-row">
            <input type="text" class="cw-input" id="cwNewTraitLabel" placeholder="新增特征（如：左眉小痣）" style="width:170px;" />
            <select class="cw-select" id="cwNewTraitCat">
              <option value="mark">标志印记</option>
              <option value="face">五官骨相</option>
              <option value="skin">肤色</option>
              <option value="hair">发际线/发质</option>
              <option value="body">身形比例</option>
              <option value="style">气质风格</option>
            </select>
            <input type="text" class="cw-input" id="cwNewTraitTag" placeholder="提示词锚点描述（留空同特征名）" style="flex:1;min-width:160px;" />
            <button type="button" class="cw-btn cw-btn-amber cw-btn-sm" id="cwBtnAddTrait">🔒 添加锁定特征</button>
          </div>
        </div>

        <div class="cw-body">
          <!-- Left: Multi-Outfit List -->
          <div class="cw-col">
            <div class="cw-col-head">
              <span class="cw-col-title">多套造型（${(ch?.outfits || []).length}）</span>
              <button type="button" class="cw-btn cw-btn-sm cw-btn-primary" id="cwBtnToggleNewOutfit">${ui.showNewOutfitForm ? '收起' : '+ 新建造型'}</button>
            </div>
            <div class="cw-outfit-list">${outfitsHtml}</div>
            ${ui.showNewOutfitForm ? `
              <div class="cw-new-outfit-box" id="cwNewOutfitBox">
                <input type="text" class="cw-input" id="cwNewOutfitName" placeholder="造型名称（如：机场便装）" />
                <textarea class="cw-textarea" id="cwNewOutfitClothing" placeholder="主服装描述"></textarea>
                <input type="text" class="cw-input" id="cwNewOutfitPalette" placeholder="主色调（如 #111827, #60A5FA）" />
                <button type="button" class="cw-btn cw-btn-primary cw-btn-sm" id="cwBtnCreateOutfit">创建造型 v1</button>
              </div>
            ` : ''}
          </div>

          <!-- Center: Structured Outfit Editor -->
          <div class="cw-col">
            <div class="cw-col-head">
              <span class="cw-col-title">造型详情编辑：${escHtml(outfit ? `${outfit.name} (v${outfit.currentVersion})` : '未选中')}</span>
              ${outfit && ch?.activeOutfitId === outfit.outfitId ? '<span class="cw-pill cw-pill-active">当前默认造型</span>' : ''}
            </div>
            ${outfit ? `
              <div class="cw-form-grid">
                <div class="cw-field is-full">
                  <label for="cwFieldClothing">服装（clothing）</label>
                  <textarea class="cw-textarea" id="cwFieldClothing">${escHtml(f.clothing)}</textarea>
                </div>
                <div class="cw-field">
                  <label for="cwFieldHair">发型/发色（hair）</label>
                  <input type="text" class="cw-input" id="cwFieldHair" value="${escHtml(f.hair)}" />
                </div>
                <div class="cw-field">
                  <label for="cwFieldAccessories">配饰（accessories）</label>
                  <input type="text" class="cw-input" id="cwFieldAccessories" value="${escHtml(f.accessories)}" />
                </div>
                <div class="cw-field">
                  <label for="cwFieldMakeup">妆容（makeup）</label>
                  <input type="text" class="cw-input" id="cwFieldMakeup" value="${escHtml(f.makeup)}" />
                </div>
                <div class="cw-field">
                  <label for="cwFieldShoes">鞋履（shoes）</label>
                  <input type="text" class="cw-input" id="cwFieldShoes" value="${escHtml(f.shoes)}" />
                </div>
                <div class="cw-field">
                  <label for="cwFieldPalette">主色调（palette，逗号分隔）</label>
                  <input type="text" class="cw-input" id="cwFieldPalette" value="${escHtml((f.palette || []).join(', '))}" />
                </div>
                <div class="cw-field">
                  <label for="cwVersionNote">版本说明（新版本备注）</label>
                  <input type="text" class="cw-input" id="cwVersionNote" placeholder="如：加深外套雨湿反光细节" />
                </div>
                <div class="cw-field is-full">
                  <label for="cwFieldExtra">补充提示词（extraPrompt）</label>
                  <textarea class="cw-textarea" id="cwFieldExtra" style="min-height:38px;">${escHtml(f.extraPrompt)}</textarea>
                </div>
              </div>
              <div class="cw-editor-actions">
                <div class="cw-editor-actions-group">
                  <button type="button" class="cw-btn cw-btn-primary" id="cwBtnSaveVersion">保存为新版本 (v${Number(outfit.latestVersion || 1) + 1})</button>
                  <button type="button" class="cw-btn" id="cwBtnSetActive">设为当前造型</button>
                </div>
                <span class="cw-traits-sub">不可变快照 · 保存不会覆盖旧版本</span>
              </div>
            ` : '<p class="cw-traits-sub">请先创建一套造型。</p>'}
          </div>

          <!-- Right: Version History Timeline -->
          <div class="cw-col">
            <div class="cw-col-head">
              <span class="cw-col-title">版本历史时间线（${historyItems.length}）</span>
            </div>
            <div class="cw-history-list">${historyHtml || '<span class="cw-traits-sub">暂无历史版本</span>'}</div>
          </div>
        </div>

        <!-- Footer: Apply to Shot + Live Prompt Preview -->
        <div class="cw-footer">
          <div class="cw-apply-row">
            <div class="cw-apply-controls">
              <label for="cwShotSelect" style="font-size:12px;font-weight:700;color:#cbd5e1;">应用到分镜：</label>
              <select class="cw-select" id="cwShotSelect">${shotOptionsHtml}</select>
              <button type="button" class="cw-btn cw-btn-primary" id="cwBtnApplyShot">应用造型到分镜</button>
              <span class="cw-status-msg ${ui.statusError ? 'is-error' : ''}" id="cwStatusMsg">${escHtml(ui.statusMsg)}</span>
            </div>
            <span class="cw-traits-sub">自动与 Q3 [[LIGHTING: ...]] 共存且幂等不重复</span>
          </div>
          <div class="cw-preview-box" id="cwPromptPreview">${highlightPreviewHtml(activePreview)}</div>
        </div>
      </div>
    `;

    bindEvents(modal);
  }

  function updateLivePreview(modal) {
    const ch = getCurrentChar();
    const outfit = getCurrentOutfit();
    if (!ch || !outfit) return;
    const fields = getEditorFieldsFromDom(modal);
    const virtualOutfit = {
      ...outfit,
      fields,
      history: [{ version: outfit.currentVersion, fields }],
    };
    const text = composePromptPreview(ui.basePromptSample, ch, virtualOutfit, outfit.currentVersion);
    const box = modal.querySelector('#cwPromptPreview');
    if (box) box.innerHTML = highlightPreviewHtml(text);
  }

  function bindEvents(modal) {
    modal.querySelector('#cwBtnClose')?.addEventListener('click', closeModal);
    modal.onclick = (e) => {
      if (e.target === modal) closeModal();
    };

    modal.querySelectorAll('[data-cw-char]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.selectedCharacterId = btn.getAttribute('data-cw-char');
        ui.selectedOutfitId = null;
        ui.showNewOutfitForm = false;
        setStatus('');
        render();
      });
    });

    modal.querySelectorAll('[data-cw-outfit]').forEach((card) => {
      card.addEventListener('click', () => {
        ui.selectedOutfitId = card.getAttribute('data-cw-outfit');
        setStatus('');
        render();
      });
    });

    modal.querySelector('#cwBtnToggleNewOutfit')?.addEventListener('click', () => {
      ui.showNewOutfitForm = !ui.showNewOutfitForm;
      render();
    });

    modal.querySelector('#cwBtnAddTrait')?.addEventListener('click', handleAddTrait);
    modal.querySelector('#cwBtnCreateOutfit')?.addEventListener('click', handleCreateOutfit);
    modal.querySelector('#cwBtnSaveVersion')?.addEventListener('click', handleSaveVersion);
    modal.querySelector('#cwBtnSetActive')?.addEventListener('click', handleSetActive);
    modal.querySelector('#cwBtnApplyShot')?.addEventListener('click', handleApplyShot);

    modal.querySelectorAll('[data-cw-rollback]').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleRollback(Number(btn.getAttribute('data-cw-rollback')));
      });
    });

    modal.querySelector('#cwShotSelect')?.addEventListener('change', (e) => {
      ui.selectedShotId = e.target.value;
    });

    ['#cwFieldClothing', '#cwFieldHair', '#cwFieldAccessories', '#cwFieldMakeup', '#cwFieldShoes', '#cwFieldPalette', '#cwFieldExtra'].forEach((sel) => {
      const el = modal.querySelector(sel);
      if (el) {
        el.addEventListener('input', () => updateLivePreview(modal));
      }
    });
  }

  async function handleAddTrait() {
    const modal = document.getElementById('characterWardrobeModal');
    const ch = getCurrentChar();
    if (!modal || !ch) return;
    const label = modal.querySelector('#cwNewTraitLabel')?.value.trim() || '';
    const category = modal.querySelector('#cwNewTraitCat')?.value || 'mark';
    const promptTag = modal.querySelector('#cwNewTraitTag')?.value.trim() || label;
    if (!label) {
      setStatus('请填写签名特征名称', true);
      render();
      return;
    }

    const trait = {
      id: `t_${slugId('trait', label)}_${Date.now().toString(36).slice(-3)}`,
      label,
      category,
      promptTag,
      locked: true,
    };

    if (ui.mode === 'online') {
      try {
        const out = await apiRequest('/api/wardrobe/traits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: PROJECT_ID, characterId: ch.characterId, trait }),
        });
        if (out && out.ok && out.character) {
          ui.data.characters[ch.characterId] = out.character;
          saveLocalData(ui.data);
          setStatus(`已锁定特征「${label}」`);
          render();
          return;
        }
      } catch (_) {
        ui.mode = 'offline';
      }
    }

    ch.traits.push(trait);
    ch.updatedAt = new Date().toISOString();
    saveLocalData(ui.data);
    setStatus(`已锁定特征「${label}」`);
    render();
  }

  async function handleCreateOutfit() {
    const modal = document.getElementById('characterWardrobeModal');
    const ch = getCurrentChar();
    if (!modal || !ch) return;
    const name = modal.querySelector('#cwNewOutfitName')?.value.trim() || '';
    const clothing = modal.querySelector('#cwNewOutfitClothing')?.value.trim() || '';
    const palette = parsePalette(modal.querySelector('#cwNewOutfitPalette')?.value || '');
    if (!name) {
      setStatus('请填写造型名称', true);
      render();
      return;
    }

    const payload = {
      projectId: PROJECT_ID,
      characterId: ch.characterId,
      name,
      fields: { clothing, hair: '', accessories: '', makeup: '', shoes: '', palette, extraPrompt: '' },
      note: '新建造型',
    };

    if (ui.mode === 'online') {
      try {
        const out = await apiRequest('/api/wardrobe/outfits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (out && out.ok && out.character && out.outfit) {
          ui.data.characters[ch.characterId] = out.character;
          ui.selectedOutfitId = out.outfit.outfitId;
          ui.showNewOutfitForm = false;
          saveLocalData(ui.data);
          setStatus(`已新建造型「${name}」v1`);
          render();
          return;
        }
      } catch (_) {
        ui.mode = 'offline';
      }
    }

    const ts = new Date().toISOString();
    const outfitId = `outfit_${slugId('look', name)}_${Date.now().toString(36).slice(-3)}`;
    const fields = deepClone(payload.fields);
    ch.outfits.push({
      outfitId,
      name,
      currentVersion: 1,
      latestVersion: 1,
      createdAt: ts,
      updatedAt: ts,
      fields,
      history: [{
        version: 1,
        note: '新建造型',
        createdAt: ts,
        rolledBackFrom: null,
        fields: deepClone(fields),
        summary: summarizeFields(fields),
      }],
    });
    ui.selectedOutfitId = outfitId;
    ui.showNewOutfitForm = false;
    saveLocalData(ui.data);
    setStatus(`已新建造型「${name}」v1`);
    render();
  }

  async function handleSaveVersion() {
    const modal = document.getElementById('characterWardrobeModal');
    const ch = getCurrentChar();
    const outfit = getCurrentOutfit();
    if (!modal || !ch || !outfit) return;
    const fields = getEditorFieldsFromDom(modal);
    const note = modal.querySelector('#cwVersionNote')?.value.trim() || `更新至 v${Number(outfit.latestVersion || 1) + 1}`;

    if (ui.mode === 'online') {
      try {
        const out = await apiRequest('/api/wardrobe/outfits/version', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: PROJECT_ID,
            characterId: ch.characterId,
            outfitId: outfit.outfitId,
            fields,
            note,
          }),
        });
        if (out && out.ok && out.character) {
          ui.data.characters[ch.characterId] = out.character;
          saveLocalData(ui.data);
          setStatus(`已保存「${outfit.name}」新版本 v${out.version?.version || ''}`);
          render();
          return;
        }
      } catch (_) {
        ui.mode = 'offline';
      }
    }

    const ts = new Date().toISOString();
    const nextVer = Number(outfit.latestVersion || outfit.history.length || 1) + 1;
    outfit.history.push({
      version: nextVer,
      note,
      createdAt: ts,
      rolledBackFrom: null,
      fields: deepClone(fields),
      summary: summarizeFields(fields),
    });
    outfit.latestVersion = nextVer;
    outfit.currentVersion = nextVer;
    outfit.fields = deepClone(fields);
    outfit.updatedAt = ts;
    if (ch.activeOutfitId === outfit.outfitId) ch.activeVersion = nextVer;
    saveLocalData(ui.data);
    setStatus(`已保存「${outfit.name}」新版本 v${nextVer}`);
    render();
  }

  async function handleRollback(targetVersion) {
    const ch = getCurrentChar();
    const outfit = getCurrentOutfit();
    if (!ch || !outfit) return;

    if (ui.mode === 'online') {
      try {
        const out = await apiRequest('/api/wardrobe/outfits/rollback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: PROJECT_ID,
            characterId: ch.characterId,
            outfitId: outfit.outfitId,
            targetVersion,
          }),
        });
        if (out && out.ok && out.character) {
          ui.data.characters[ch.characterId] = out.character;
          saveLocalData(ui.data);
          setStatus(`已从 v${targetVersion} 回退生成新修订 v${out.version?.version || ''}`);
          render();
          return;
        }
      } catch (_) {
        ui.mode = 'offline';
      }
    }

    const snap = outfit.history.find((s) => s.version === targetVersion);
    if (!snap) return;
    const ts = new Date().toISOString();
    const nextVer = Number(outfit.latestVersion || outfit.history.length || 1) + 1;
    outfit.history.push({
      version: nextVer,
      note: `回退至 v${targetVersion}`,
      createdAt: ts,
      rolledBackFrom: targetVersion,
      fields: deepClone(snap.fields),
      summary: summarizeFields(snap.fields),
    });
    outfit.latestVersion = nextVer;
    outfit.currentVersion = nextVer;
    outfit.fields = deepClone(snap.fields);
    outfit.updatedAt = ts;
    if (ch.activeOutfitId === outfit.outfitId) ch.activeVersion = nextVer;
    saveLocalData(ui.data);
    setStatus(`已从 v${targetVersion} 回退生成新修订 v${nextVer}`);
    render();
  }

  async function handleSetActive() {
    const ch = getCurrentChar();
    const outfit = getCurrentOutfit();
    if (!ch || !outfit) return;

    if (ui.mode === 'online') {
      try {
        const out = await apiRequest('/api/wardrobe/outfits/active', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: PROJECT_ID,
            characterId: ch.characterId,
            outfitId: outfit.outfitId,
            version: outfit.currentVersion,
          }),
        });
        if (out && out.ok && out.character) {
          ui.data.characters[ch.characterId] = out.character;
          saveLocalData(ui.data);
          setStatus(`已将「${outfit.name} v${outfit.currentVersion}」设为当前默认造型`);
          render();
          return;
        }
      } catch (_) {
        ui.mode = 'offline';
      }
    }

    ch.activeOutfitId = outfit.outfitId;
    ch.activeVersion = outfit.currentVersion;
    ch.updatedAt = new Date().toISOString();
    saveLocalData(ui.data);
    setStatus(`已将「${outfit.name} v${outfit.currentVersion}」设为当前默认造型`);
    render();
  }

  async function handleApplyShot() {
    const ch = getCurrentChar();
    const outfit = getCurrentOutfit();
    if (!ch || !outfit) return;
    const shotId = ui.selectedShotId || 'shot_01';

    if (ui.mode === 'online') {
      try {
        const out = await apiRequest('/api/wardrobe/apply-shot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: PROJECT_ID,
            shotId,
            characterId: ch.characterId,
            outfitId: outfit.outfitId,
            version: outfit.currentVersion,
            basePrompt: ui.basePromptSample,
          }),
        });
        if (out && out.ok && out.binding) {
          ui.data.shotBindings = out.shotBindings || ui.data.shotBindings || {};
          ui.data.shotBindings[shotId] = out.binding;
          saveLocalData(ui.data);
          setStatus(`已绑定到 ${shotId}：${ch.name}·${outfit.name} v${outfit.currentVersion}`);
          render();
          return;
        }
      } catch (_) {
        ui.mode = 'offline';
      }
    }

    const composedPrompt = composePromptPreview(ui.basePromptSample, ch, outfit, outfit.currentVersion);
    ui.data.shotBindings = ui.data.shotBindings || {};
    ui.data.shotBindings[shotId] = {
      shotId,
      characterId: ch.characterId,
      characterName: ch.name,
      outfitId: outfit.outfitId,
      outfitName: outfit.name,
      version: outfit.currentVersion,
      composedPrompt,
      boundAt: new Date().toISOString(),
    };
    saveLocalData(ui.data);
    setStatus(`已绑定到 ${shotId}：${ch.name}·${outfit.name} v${outfit.currentVersion}`);
    render();
  }

  async function openModal() {
    const modal = document.getElementById('characterWardrobeModal');
    if (!modal) return;
    if (!ui.data) await loadState();
    modal.classList.add('open');
    modal.style.display = 'flex';
    render();
  }

  function closeModal() {
    const modal = document.getElementById('characterWardrobeModal');
    if (!modal) return;
    modal.classList.remove('open');
    modal.style.display = 'none';
  }

  function init() {
    const btn = document.getElementById('btnCharacterWardrobe');
    if (btn && !btn.dataset.cwBound) {
      btn.dataset.cwBound = '1';
      btn.addEventListener('click', openModal);
    }
    window.ReelNodeWardrobe = {
      open: openModal,
      close: closeModal,
      getState: () => ui.data,
      composePromptPreview,
      storageKey: STORAGE_KEY,
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
