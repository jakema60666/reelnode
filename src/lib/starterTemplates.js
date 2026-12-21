/**
 * 内置模板市场 / 启动模板包（强制通过 sanitizeTemplateExport 脱敏）
 */
import { sanitizeTemplateExport } from './round2Features.js';

export const STARTER_TEMPLATES = [
  {
    id: 'tpl_rainy_chase_16_9',
    name: '电影感雨夜追击（16:9 叙事短片）',
    category: 'narrative',
    aspectRatio: '16:9',
    description: '包含剧本分镜 → 主角设定图 → 霓虹雨夜追逐视频 → 氛围 BGM 与对白合成完整链路。',
    nodes: [
      { id: 'n_script', type: 'script', title: '雨夜追击分镜', x: 80, y: 120, data: { shots: [{ id: 1, size: 'LS', move: 'tracking', duration: 4, imagePrompt: '霓虹雨夜窄巷背影，积水反光，16:9 电影感', videoPrompt: '手持跟拍主角奔跑穿过雨幕', dialogue: '快走！他们追上来了。' }] } },
      { id: 'n_img', type: 'image', title: '主角定妆帧', x: 420, y: 80, data: { provider: 'nano-banana-3-web', ratio: '16:9', prompt: '冷色调电影感，风衣主角，雨水打湿发梢，35mm anamorphic' } },
      { id: 'n_vid', type: 'video', title: '追逐镜头 Veo', x: 740, y: 80, data: { provider: 'veo-web', fallbackApiModel: 'veo-3.1-generate-preview', cameraMove: 'tracking', duration: 6, prompt: '高速跟拍，霓虹反射水花四溅' } },
      { id: 'n_aud', type: 'audio', title: '雨声与心跳 BGM', x: 740, y: 360, data: { mode: 'bgm', prompt: '低沉电子脉冲结合雨夜环境音效' } },
      { id: 'n_comp', type: 'compose', title: '16:9 粗剪合成', x: 1080, y: 180, data: { ratio: '16:9' } },
    ],
    edges: [
      { from: 'n_script', to: 'n_img' },
      { from: 'n_img', to: 'n_vid' },
      { from: 'n_vid', to: 'n_comp' },
      { from: 'n_aud', to: 'n_comp' },
    ],
  },
  {
    id: 'tpl_product_ad_30s',
    name: '30 秒智能产品广告（电商展示）',
    category: 'commercial',
    aspectRatio: '16:9',
    description: '围绕卖点脚本 → 产品主视觉 → 微距旋转展示 → 口播配音与节奏剪辑。',
    nodes: [
      { id: 'p_script', type: 'script', title: '30s 卖点脚本', x: 80, y: 120, data: { shots: [{ id: 1, size: 'ECU', move: 'orbit', duration: 5, imagePrompt: '极简暗场金属质感智能耳机特写', videoPrompt: '缓慢 180° 环绕高光流转', dialogue: '静谧，不止于降噪。' }] } },
      { id: 'p_img', type: 'image', title: '主KV 棚拍', x: 420, y: 80, data: { provider: 'nano-banana-3-web', ratio: '16:9', prompt: '商业摄影棚暗调轮廓光，悬浮产品特写，85mm macro' } },
      { id: 'p_vid', type: 'video', title: '环绕展示镜头', x: 740, y: 80, data: { provider: 'flow-veo-web', fallbackApiModel: 'gemini-omni-flash-flow', cameraMove: 'orbit', duration: 8, nativeAudio: true } },
      { id: 'p_tts', type: 'audio', title: '质感男声旁白', x: 740, y: 360, data: { mode: 'tts', voice: 'Charon', text: '新一代旗舰降噪，让世界瞬间安静。' } },
      { id: 'p_comp', type: 'compose', title: '广告成片轨', x: 1080, y: 180, data: { ratio: '16:9' } },
    ],
    edges: [
      { from: 'p_script', to: 'p_img' },
      { from: 'p_img', to: 'p_vid' },
      { from: 'p_vid', to: 'p_comp' },
      { from: 'p_tts', to: 'p_comp' },
    ],
  },
  {
    id: 'tpl_vertical_comic_3_4',
    name: '3:4 竖屏 AI 漫剧分镜流水线',
    category: 'comic',
    aspectRatio: '3:4',
    description: '专为竖屏漫剧打造的 3:4 多格分镜模板，支持 @char_x 角色锁定、对白气泡配音与连镜导出。',
    nodes: [
      { id: 'c_script', type: 'script', title: '竖屏漫剧分镜表', x: 80, y: 120, data: { shots: [{ id: 1, size: 'MCU', move: 'push', duration: 3, imagePrompt: '3:4 竖屏韩漫厚涂风，@char_main 雨中回眸，高反差光影', videoPrompt: '轻推近人物眼神情绪特写', dialogue: '你以为我还会等吗？' }] } },
      { id: 'c_prompt', type: 'text', title: '角色与画风锁定', x: 400, y: 30, data: { text: '@char_main 韩漫精修厚涂，清晰线稿，冷暖对比，3:4 竖屏构图' } },
      { id: 'c_img', type: 'image', title: '分镜主图 3:4', x: 420, y: 200, data: { provider: 'nano-banana-3-web', ratio: '3:4', prompt: '@char_main 情绪特写，电影感纵深' } },
      { id: 'c_vid', type: 'video', title: '微动态漫剧镜', x: 740, y: 160, data: { provider: 'omni-flow-web', fallbackApiModel: 'gemini-omni-flow', cameraMove: 'push', duration: 5, prompt: '发丝与雨滴轻微飘动，镜头缓推' } },
      { id: 'c_tts', type: 'audio', title: '主角台词配音', x: 740, y: 400, data: { mode: 'tts', voice: 'Kore', text: '你以为我还会等吗？' } },
      { id: 'c_comp', type: 'compose', title: '3:4 成片导出', x: 1080, y: 220, data: { ratio: '3:4' } },
    ],
    edges: [
      { from: 'c_script', to: 'c_img' },
      { from: 'c_prompt', to: 'c_img' },
      { from: 'c_img', to: 'c_vid' },
      { from: 'c_vid', to: 'c_comp' },
      { from: 'c_tts', to: 'c_comp' },
    ],
  },
];

export function exportSanitizedTemplatePack(templates = STARTER_TEMPLATES, meta = {}) {
  const rawPack = {
    schema: 'libtv-studio-template-pack/v1',
    exportedAt: new Date().toISOString(),
    meta: { author: meta.author || 'LibTV Studio', ...meta },
    templates: Array.isArray(templates) ? templates : [],
  };
  return sanitizeTemplateExport(rawPack);
}

export function importTemplatePack(rawJsonOrObj) {
  const obj = typeof rawJsonOrObj === 'string' ? JSON.parse(rawJsonOrObj) : rawJsonOrObj;
  if (!obj || !Array.isArray(obj.templates)) {
    return { ok: false, error: 'INVALID_TEMPLATE_PACK: missing templates array' };
  }
  const sanitized = sanitizeTemplateExport(obj);
  return {
    ok: true,
    count: sanitized.templates.length,
    templates: sanitized.templates.filter((t) => t && t.id && t.name && Array.isArray(t.nodes)),
  };
}
