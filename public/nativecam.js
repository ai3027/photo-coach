// 原生相机层（APK 内）：预览、变焦、拍照交给 Kotlin/Java 的 CameraX（NativeCamera 插件），
// WebView 透明叠在预览上只画 HUD。网页版没有这个插件，仍走 getUserMedia。
// 分析也在这里：原生 ImageAnalysis 跑 MediaPipe 姿态 + 出 96×54 缩略图，以 "pose" / "frame" 事件推给 JS。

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
export async function ncCapture({ save = true, thumbWidth = 0, crop = null, mode = "preview" } = {}) {
  // mode: "preview" = 存取景器那一路（1440p、同样的锐化降噪、零延迟）；"full" = 系统全像素静态图（可带厂商夜景/HDR）
  const r = await call("capture", { save, thumbWidth, crop, mode });
  return { width: r.width, height: r.height, thumb: r.thumb || null };
}

/** 姿态关键点事件（约 10 fps）：ev.lms = [[x,y,z,visibility]×33]（整幅归一化、不镜像）或 null；ev.error 为加载/推理错误 */
export function ncOnPose(cb) {
  return plugin().addListener("pose", (ev) => cb(ev));
}

/** 像素缩略图事件（约 4.5 fps）：ev = { w: 96, h: 54, rgb: base64(RGB) }，已经是取景框可见区域、前置已镜像 */
export function ncOnFrame(cb) {
  return plugin().addListener("frame", (ev) => cb(ev));
}

/** 场景分类事件（每 3 秒一次）：ev.labels = [{ name, score }]（EfficientNet-Lite0，和网页版同一个模型） */
export function ncOnLabels(cb) {
  return plugin().addListener("labels", (ev) => cb(ev));
}

/** 水平仪事件（约 8 fps）：ev.roll = 手机右侧往下歪的度数（顺时针为正） */
export function ncOnLevel(cb) {
  return plugin().addListener("level", (ev) => cb(ev));
}

/** 系统本地 TTS 朗读一段文字（不联网）；引擎没就绪会 reject */
export function ncSpeak(text) {
  return call("speak", { text });
}

export function ncStopSpeak() {
  return call("stopSpeak");
}

export function ncSetDisplayRotation(angle) {
  return call("setDisplayRotation", { rotation: Math.round((((angle % 360) + 360) % 360) / 90) });
}

/** 开/关厂商扩展（AI/HDR/夜景），会重绑相机；返回当前生效的处理方式 */
export function ncSetProcessing(on) {
  return call("setProcessing", { extensions: !!on });
}

export function ncSetCrop(crop) {
  return call("setCrop", { crop: crop || null });
}

/** 插件拒绝时的友好提示 */
export function ncError(e, $) {
  const msg = e?.message || String(e);
  if (/PERMISSION/.test(msg)) return "相机权限没给：到系统设置里允许「取景教练」使用相机，再回来重试";
  return msg;
}
