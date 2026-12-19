interface DocumentPictureInPictureApi {
  requestWindow(options?: { width?: number; height?: number; disallowReturnToOpener?: boolean }): Promise<Window>;
}

export interface FloatingView {
  window: Window;
  canvas: HTMLCanvasElement;
}

/** Open a Document Picture-in-Picture window, or null when unsupported. */
export async function openPictureInPicture(width = 360, height = 300): Promise<FloatingView | null> {
  const api = (window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi }).documentPictureInPicture;
  if (!api) return null;
  let pip: Window;
  try {
    pip = await api.requestWindow({ width, height });
  } catch {
    return null;
  }
  pip.document.title = '声形 · 漂浮视窗';
  const style = pip.document.createElement('style');
  style.textContent = 'html,body{margin:0;height:100%;background:#0b0f0e;overflow:hidden}canvas{display:block;width:100%;height:100%}';
  pip.document.head.appendChild(style);
  const canvas = pip.document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 600;
  canvas.setAttribute('aria-label', '漂浮的实时声音形状');
  pip.document.body.appendChild(canvas);
  return { window: pip, canvas };
}
