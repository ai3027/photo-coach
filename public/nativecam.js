// 原生相机层（APK 内）：预览、变焦、拍照交给 Kotlin/Java 的 CameraX（NativeCamera 插件），
// WebView 透明叠在预览上只画 HUD。网页版没有这个插件，仍走 getUserMedia。
// 第一步只做预览 + 变焦 + 全像素拍照；姿态 / 像素分析还是空，第二步从原生 ImageAnalysis 推过来。

export const hasNativeCam = () =>
  typeof window !== "undefined" && !!window.Capacitor?.isNativePlatform?.() && !!window.Capacitor?.Plugins?.NativeCamera;

const plugin = () => window.Capacitor.Plugins.NativeCamera;
const call = (method, opts = {}) => plugin()[method](opts);

/** 启动预览。返回 { zoomMin, zoomMax, zoom, facing, frameWidth, frameHeight } */
export async function ncStart(front) {
  const r = await call("start", { facing: !!front });
  return { ...r, frameWidth: r.frameWidth || 3, frameHeight: r.frameHeight || 4 };
}

export async function ncStop() {
  try { await call("stop"); } catch {}
}

export function ncSetZoom(ratio) {
  return call("setZoom", { ratio });
}

export function ncSetFit(cover) {
  return call("setFit", { cover: !!cover });
}

/** 全像素拍照；save=false 只拿缩略图（给模型看图），crop 为取景框可见区域（归一化） */
export async function ncCapture({ save = true, thumbWidth = 0, crop = null } = {}) {
  const r = await call("capture", { save, thumbWidth, crop });
  return { width: r.width, height: r.height, thumb: r.thumb || null };
}

/** 插件拒绝时的友好提示 */
export function ncError(e, $) {
  const msg = e?.message || String(e);
  if (/PERMISSION/.test(msg)) return "相机权限没给：到系统设置里允许「取景教练」使用相机，再回来重试";
  return msg;
}
