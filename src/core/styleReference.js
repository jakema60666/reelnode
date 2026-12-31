/**
 * Style reference image: a typed reference that truly rides dispatch
 * alongside the style-pack text injection. The declaration pins its
 * slot and scope — borrow rendering style / palette / line work only,
 * never the people, composition or props in the reference image.
 */

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

const BINDING_KEYS = ['id', 'path', 'url', 'uri', 'mediaUrl', 'relPath', 'outputPath', 'dataUri', 'sha256'];

export function hasStyleReferenceBinding(ref) {
  if (!ref || typeof ref !== 'object') return false;
  return BINDING_KEYS.some((k) => clean(ref[k]));
}

/**
 * Normalize payload style reference input.
 * Accepts: true (requested but unbound -> error), an object, or an
 * array of objects (first bound entry wins; extras reported).
 */
export function normalizeStyleReference(input) {
  if (input === undefined || input === null || input === false) {
    return { requested: false, ok: true, reference: null, extras: 0 };
  }
  const list = Array.isArray(input) ? input : [input];
  const bound = list.filter((r) => hasStyleReferenceBinding(r));
  if (bound.length === 0) {
    return {
      requested: true,
      ok: false,
      error: 'STYLE_REFERENCE_MISSING',
      code: 'STYLE_REFERENCE_MISSING',
      message: '风格参考图派发需要真实绑定（path/url/id/dataUri 等），已阻断且未伪造',
      reference: null,
      extras: 0,
    };
  }
  const src = bound[0];
  const entry = { type: 'style_reference', role: 'style_reference' };
  for (const key of BINDING_KEYS) {
    if (clean(src[key])) entry[key] = clean(src[key]);
  }
  entry.name = clean(src.name || src.label) || '风格参考图';
  if (!entry.id) {
    entry.id = `style-ref-${entry.path || entry.url || entry.dataUri.slice(0, 32)}`;
  }
  return { requested: true, ok: true, reference: entry, extras: bound.length - 1 };
}

export function compileStyleReferenceDeclaration(slot, { stylePackName = '' } = {}) {
  const pack = clean(stylePackName);
  return `【风格参考图】[图${slot}]为风格参考图${pack ? `（与画风包「${pack}」文字注入并存）` : ''}：`
    + '只借它的渲染画风、色板、线条与质感，不借其中的人物长相、服装、构图与道具；'
    + '人物与场景仍以角色卡/场景卡和站位声明为准。';
}
