/**
 * 离线抠图 Web Worker 脚手架（非主线程运行 @imgly/background-removal）
 * 在 Electron / 浏览器构建中安装可选依赖 `@imgly/background-removal` 后即可零成本本地抠图。
 */

export interface CutoutRequest {
  id: string;
  imageUrl: string;
  model?: 'small' | 'medium';
}

export interface CutoutResponse {
  id: string;
  ok: boolean;
  blob?: Blob;
  error?: string;
}

self.onmessage = async (event: MessageEvent<CutoutRequest>) => {
  const { id, imageUrl, model = 'small' } = event.data || {};
  if (!id || !imageUrl) {
    self.postMessage({ id: id || 'unknown', ok: false, error: 'INVALID_CUTOUT_REQUEST' } satisfies CutoutResponse);
    return;
  }

  try {
    // Dynamic import keeps desktop bundle lightweight if optional package isn't installed
    const mod: any = await import(/* @vite-ignore */ '@imgly/background-removal');
    const removeBackground = mod?.removeBackground || mod?.default;
    if (typeof removeBackground !== 'function') {
      self.postMessage({ id, ok: false, error: 'MISSING_OPTIONAL_DEP:@imgly/background-removal' } satisfies CutoutResponse);
      return;
    }
    const blob: Blob = await removeBackground(imageUrl, { model });
    self.postMessage({ id, ok: true, blob } satisfies CutoutResponse);
  } catch (err: any) {
    self.postMessage({
      id,
      ok: false,
      error: err?.message || 'CUTOUT_FAILED',
    } satisfies CutoutResponse);
  }
};
