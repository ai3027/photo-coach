// 主流程：相机 → 视觉层 → 规则层 → AI 建议 → 叠加层
import { createCV, analyzeFrame, analyzePixels, classifyFrame, regionLum } from "/cv.js";
import { POSES, normalizePose, matchPose, bestPose, ghostPoints, GHOST_LINKS, POSE_OK, POSE_OFF } from "/poses.js";
import { evaluateRules, guessScene, SCENES, SCENE_ICON } from "/rules.js";
import { Overlay } from "/overlay.js";
import { hasNativeCam, ncStart, ncSetZoom, ncSetFit, ncCapture, ncError, ncOnPose, ncOnFrame, ncOnLabels, ncSetCrop, ncOnLevel, ncSpeak, ncStopSpeak, ncSetDisplayRotation, ncSetProcessing } from "/nativecam.js";
import { NATIVE, fetchJSON, loadConfig, getSettings, saveSettings as saveSettingsApi, runAdvice, runInspire, runLook, runTest, savePhotoNative } from "/api.js";

const $ = (id) => document.getElementById(id);
// APK 里有原生相机插件（CameraX）：预览/变焦/拍照走原生，网页只做 HUD；网页版没有，走 getUserMedia
const NC = hasNativeCam();
const video = $("cam");
const ov = new Overlay($("overlay"));
let cv = null;
const r2 = (v) => Math.round(v * 100) / 100;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmtZoom = (v) => (Number.isInteger(v) ? `${v}x` : `${+v.toFixed(1)}x`);

const S = {
  front: true, ready: false,
  showGrid: true, showSkel: true, showHorizon: true, muted: false,
  sceneUser: "自动", scene: "通用", sceneGuess: { scene: "通用", why: "" }, labels: [],
  pix: null, person: null, personView: null, faceLum: null, bgLum: null, backlight: false,
  selectedPose: null, match: null, matchInfo: null, poseGuess: null,
  hints: [], advice: null, adviceAt: 0, recent: [], inFlight: false, lastCall: 0, stableSince: 0, lastSig: "", force: false,
  hasKey: false, mock: false, allowImage: false,
  fps: 0, frames: 0, fpsT: 0,
  // 镜头与变焦
  track: null, deviceId: null, lenses: [], zoom: 1, zoomCap: null, zoomHW: false, presets: [1, 2, 3, 5], crop: null,
  // 自动长焦：放大到 TELE_AT 时探测并切到独立的长焦摄像头，缩回 WIDE_AT 以下再切回广角
  tele: null, wideId: null, onTele: false, teleProbed: false, teleLockUntil: 0, switching: false,
  // 取景画幅：false = 整幅 4:3 全露出（上下留黑边，同原生默认）；true = 全屏铺满、裁两侧
  fitCover: localStorage.getItem("pc.fitCover") === "1",
  // 倒计时拍照：0 关闭；3/5/10 秒。按快门 → 倒数 → 拍，倒数中再按一次取消
  timer: +(localStorage.getItem("pc.timer") || 0),
  // 水平仪（原生加速度计给的滚转角，度）与语音播报开关
  level: null, voice: localStorage.getItem("pc.voice") === "1",
  processing: "standard", // 原生成片的处理方式：standard / auto / hdr / night（厂商扩展）
  captureMode: localStorage.getItem("pc.captureMode") || "preview", // preview = 缩图+锐化；full = 全像素；full+ = 全像素+厂商 AI（偏红调色）
  // 原生模式：关键点和像素缩略图由原生推过来，loop 按原节奏消费（seq 变了才算新数据）
  nativeFrame: null, ncPose: null, ncPoseSeq: 0, ncPix: null, ncPixSeq: 0, ncCropKey: "", ncListening: false,
};
const TELE_AT = 2, WIDE_AT = 1.2;

// ---------- 小工具 ----------
function banner(msg, ms = 5000) {
  const b = $("banner");
  b.textContent = msg;
  b.hidden = false;
  clearTimeout(banner.t);
  banner.t = setTimeout(() => (b.hidden = true), ms);
}
function toast(msg, ms = 1800) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), ms);
}
window.addEventListener("error", (e) => banner("⚠ " + (e.message || e.error), 8000));
window.addEventListener("unhandledrejection", (e) => banner("⚠ " + (e.reason?.message || String(e.reason)), 8000));

function setStatus(extra) {
  const light = S.pix ? `光从${S.pix.light_dir} ` : "";
  const z = S.zoom > 1.001 ? `${fmtZoom(S.zoom)}${S.zoomHW ? "" : " 数字"} ` : "";
  const lens = S.onTele ? "长焦 " : "";
  const key = S.backendDown ? "后端未响应" : S.mock ? "MOCK" : S.hasKey ? (S.muted ? "建议已暂停" : "就绪") : "未配置 key";
  const proc = NC && S.processing !== "standard" ? ` · ${{ auto: "AI", hdr: "HDR", night: "夜景" }[S.processing] || S.processing}` : "";
  $("status").textContent = `${S.fps}fps · ${light}${lens}${z}· AI ${extra || key}${proc}`;
  $("status").classList.toggle("busy", !!extra);
}

// 后端被冻结时定时探测，醒了就恢复 AI 功能
// 把 loadConfig 的结果写进全局状态
async function applyConfig(cfg) {
  S.hasKey = !!cfg.hasKey;
  S.mock = !!cfg.mock;
  S.allowImage = !!cfg.allowImage;
  S.backendDown = !!cfg.backendDown;
}

async function watchBackend() {
  if (NATIVE) return;
  while (S.backendDown && !S.stopped) {
    await new Promise((r) => setTimeout(r, 10000));
    const cfg = await loadConfig(4000);
    if (!cfg.backendDown) {
      await applyConfig(cfg);
      setStatus();
      banner("后端已恢复，AI 建议可用");
      S.force = true;
    }
  }
}

// ---------- PWA：注册 Service Worker + 安装按钮 ----------
function setupPWA() {
  if (NATIVE) return;
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("SW 注册失败", e));
  }
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  let deferred = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e;
    if (!standalone) $("btnInstall").hidden = false;
  });
  $("btnInstall").addEventListener("click", async () => {
    if (!deferred) return toast("浏览器菜单 → 添加到主屏幕 / 安装应用");
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    $("btnInstall").hidden = true;
  });
}

// ---------- 启动辅助 ----------
const withTimeout = (p, ms, label) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label}超时`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
const isWebView = () => /; wv\)/.test(navigator.userAgent);
const isTimeout = (e) => /\u8d85\u65f6/.test(e?.message || "");
function friendlyCamError(e) {
  const n = e?.name || "";
  const wv = isWebView() ? " 当前像是应用内置浏览器，请复制地址到 Chrome 打开。" : "";
  const map = {
    NotAllowedError: "相机权限被拒绝：点地址栏左侧的锁 / 眼睛图标，把相机改成允许再重试。" + wv,
    PermissionDeniedError: "相机权限被拒绝：点地址栏左侧的锁 / 眼睛图标，把相机改成允许再重试。" + wv,
    NotFoundError: "没找到可用的摄像头。",
    NotReadableError: "摄像头被占用：关掉其他正在用相机的应用或旧标签页，再重试。",
    TrackStartError: "摄像头启动失败：多半被其他应用占用，关掉它们再重试。",
    AbortError: "摄像头被系统中断：多半被其他应用占用，关掉它们再重试。",
    OverconstrainedError: "摄像头不支持请求的参数，点重试会自动降级。",
    SecurityError: "当前不是安全上下文，请用 http://127.0.0.1:8787 打开。",
  };
  return map[n] || e?.message || String(e);
}

// ---------- 启动 ----------
let booting = false;
async function boot() {
  if (booting) return;
  booting = true;
  const cam = $("bootCam"), model = $("bootModel"), err = $("bootErr"), hint = $("bootHint");
  $("boot").classList.remove("hide");
  err.hidden = true;
  hint.hidden = !isWebView();
  cam.textContent = "相机：等待中…";
  model.textContent = "模型：等待中…";
  S.camError = null;
  S.camReady = false;
  const hintT = setTimeout(() => { if (!S.camReady) hint.hidden = false; }, 6000);
  try {
    if (!window.isSecureContext) throw new Error("请用 http://127.0.0.1:8787 打开（相机需要安全上下文）");
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("当前浏览器不支持相机 API，请用 Chrome 打开");
    setupPWA();
    await applyConfig(await loadConfig());
    if (S.backendDown) model.textContent = "模型：后端未响应（离线模式，规则和姿势引导可用）";
    if (S.backendDown) watchBackend();
    if (isWebView()) cam.textContent = "相机：内置浏览器通常不给网页相机权限…";
    // 先读历史闪退：即使相机/模型这次仍失败，也能先把上次堆栈留在屏幕上
    if (NC) showLastCrash();
    // 相机和模型并行加载：相机卡住不影响模型先就绪
    if (cv) { try { cv.pose?.close?.(); cv.classifier?.close?.(); } catch {} cv = null; }
    const cvP = NC
      ? (model.textContent = "模型：原生 MediaPipe（GPU，失败自动退 CPU）") && Promise.resolve({ pose: null, classifier: null, delegate: "native", useCPU: async () => {} })
      : createCV((t) => (model.textContent = "模型：" + t))
      .then((v) => { cv = v; })
      .catch((e) => {
        console.error(e);
        cv = { pose: null, classifier: null, delegate: "none", useCPU: async () => {} };
        model.textContent = "模型：加载失败（规则和建议仍可用，刷新可重试）";
      });
    const camP = startCamera()
      .then(() => { S.camReady = true; cam.textContent = "相机：✓ 就绪"; })
      .catch((e) => { console.error(e); S.camError = e; cam.textContent = "相机：✗ 没拿到相机"; });
    await Promise.allSettled([cvP, camP]);
    clearTimeout(hintT);
    if (S.camError) {
      $("bootErrMsg").textContent = friendlyCamError(S.camError);
      err.hidden = false;
      hint.hidden = true;
      return;
    }
    buildUI();
    $("boot").classList.add("hide");
    S.ready = true;
    setStatus();
    requestAnimationFrame(loop);
    if (!cv.pose && !NC) banner("姿态模型没加载成功：规则提示和建议仍可用，刷新页面可重试", 10000);
    if (NC) banner("原生相机版：预览 / 变焦 / 全像素拍照 / 姿态分析都走系统相机", 5000);
    if (!S.hasKey && !S.mock && !S.backendDown) banner("规则提示和姿势引导已可用；点右侧 ⚙️ 配置模型开启 AI 建议", 8000);
    const cap = S.zoomCap;
    const PROC = { standard: "标准处理", auto: "厂商 AI 增强", hdr: "厂商 HDR", night: "厂商夜景" };
    toast(NC && cap ? `原生相机 · 变焦 ${fmtZoom(cap.min)}–${fmtZoom(cap.max)} · ${PROC[S.processing] || S.processing}` : cap ? `检测到硬件变焦 ${fmtZoom(cap.min)}–${fmtZoom(cap.max)}${S.lenses.length > 1 ? `，${S.lenses.length} 个摄像头` : ""}` : "设备没开放硬件变焦，用数字变焦", 3500);
  } catch (e) {
    clearTimeout(hintT);
    $("bootErrMsg").textContent = e.message || String(e);
    $("bootErr").hidden = false;
    console.error(e);
  } finally {
    booting = false;
  }
}
// 重试 / 复制地址：在 buildUI 之前就可能用到，所以直接绑
$("btnRetry").addEventListener("click", () => boot());
$("btnCopyUrl").addEventListener("click", async () => {
  const url = location.href;
  try {
    await navigator.clipboard.writeText(url);
    toast("已复制，去 Chrome 里粘贴打开");
  } catch {
    window.prompt("复制这个地址到 Chrome 打开：", url);
  }
});

// ---------- 相机 / 镜头 / 变焦 ----------
function stopCamera() {
  S.track = null;
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
}

// 没有真机也没有 adb：原生层把上次闪退的堆栈写在文件里，这里读出来显示，方便截图反馈
async function showLastCrash() {
  try {
    const c = await window.Capacitor.Plugins.NativeCamera.lastCrash();
    if (!c.text) return;
    console.error("上次闪退：\n" + c.text);
    const lines = c.text.trim().split("\n");
    const head = lines.filter((l) => /^[\w.$]+(?:Exception|Error)/.test(l) || /^\s+at app\.photocoach/.test(l)).slice(0, 7);
    banner("⚠ 上次闪退：" + head.join(" | "), 30000);
    await window.Capacitor.Plugins.NativeCamera.clearCrash();
  } catch {}
}

// 原生相机（APK）：预览/变焦/拍照在 CameraX，这里只拿变焦范围和画幅，叠加层按它摆；video 元素不用
async function startCameraNative() {
  let r;
  try {
    r = await ncStart(S.front);
  } catch (e) {
    throw new Error(ncError(e));
  }
  S.front = r.facing === "front";
  S.zoomCap = { min: r.zoomMin, max: r.zoomMax, step: 0.01 };
  S.zoomHW = true;
  S.zoom = clampZoom(1);
  S.lenses = [];
  S.deviceId = null;
  S.onTele = false;
  S.nativeFrame = { videoWidth: r.frameWidth, videoHeight: r.frameHeight };
  S.processing = r.processing || "standard";
  document.documentElement.classList.add("nativeCam");
  video.hidden = true;
  ncSetFit(S.fitCover).catch(() => {});
  S.ncCropKey = "";
  listenNative();
  buildZoomUI();
  $("btnLens").hidden = true;
  updateVideoTransform();
}

// 原生推过来的两类数据：关键点（整幅归一化，和 Chrome 视频帧的约定一致）和可见区域缩略图
function listenNative() {
  if (S.ncListening) return;
  S.ncListening = true;
  ncOnPose((ev) => {
    if (ev.error) {
      console.warn(ev.error);
      banner("⚠ " + ev.error, 8000);
      return;
    }
    S.ncPose = Array.isArray(ev.lms) && ev.lms.length ? ev.lms.map(([x, y, z, visibility]) => ({ x, y, z, visibility: visibility ?? 0 })) : null;
    S.ncPoseSeq++;
  }).catch((e) => console.warn("姿态事件没挂上", e));
  ncOnFrame((ev) => onNativeThumb(ev)).catch((e) => console.warn("缩略图事件没挂上", e));
  ncOnLevel((ev) => {
    if (typeof ev.roll === "number") S.level = ev.roll;
  }).catch((e) => console.warn("水平仪事件没挂上", e));
  const syncRotation = () => ncSetDisplayRotation(screen.orientation?.angle ?? 0).catch(() => {});
  screen.orientation?.addEventListener?.("change", syncRotation);
  syncRotation();
  ncOnLabels((ev) => {
    if (ev.error) {
      console.warn(ev.error);
      return;
    }
    if (Array.isArray(ev.labels)) S.labels = ev.labels;
  }).catch((e) => console.warn("分类事件没挂上", e));
}

// 96×54 RGB（base64）→ RGBA → 复用 cv.js 的像素统计
const ncRgba = new Uint8ClampedArray(96 * 54 * 4);
function onNativeThumb(ev) {
  const n = (ev.w | 0) * (ev.h | 0);
  if (n !== 96 * 54 || typeof ev.rgb !== "string") return;
  const bin = atob(ev.rgb);
  if (bin.length < n * 3) return;
  const out = ncRgba;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    out[j] = bin.charCodeAt(i * 3);
    out[j + 1] = bin.charCodeAt(i * 3 + 1);
    out[j + 2] = bin.charCodeAt(i * 3 + 2);
    out[j + 3] = 255;
  }
  const c = S.crop, fw = S.nativeFrame.videoWidth, fh = S.nativeFrame.videoHeight;
  const pix = analyzePixels(out, c ? (c.x1 - c.x0) * fw : fw, c ? (c.y1 - c.y0) * fh : fh);
  if (pix) {
    S.ncPix = pix;
    S.ncPixSeq++;
  }
}

// 取景框露出的区域变了（切画幅 / 缩放）就告诉原生，像素分析只看这一块
function syncNativeCrop() {
  const c = S.crop;
  const key = c ? `${r2(c.x0)},${r2(c.y0)},${r2(c.x1)},${r2(c.y1)}` : "";
  if (key === S.ncCropKey) return;
  S.ncCropKey = key;
  ncSetCrop(c).catch(() => {});
}

async function startCamera() {
  if (NC) return startCameraNative();
  stopCamera();
  const videoCfg = () => ({
    ...(S.deviceId ? { deviceId: { exact: S.deviceId } } : { facingMode: S.front ? "user" : "environment" }),
    // 要 4:3 整幅传感器画面（和原生相机默认画幅一致）：16:9 只是 4:3 的居中裁切，视野窄一截。
    // 要 1080p 档：720p 预览在手机上 1x 就已经在拉伸，数字变焦后更糊。ideal 会被系统落到最接近的档位。
    width: { ideal: 1920 },
    height: { ideal: 1440 },
    aspectRatio: { ideal: 4 / 3 },
  });
  const get = (cfg) => navigator.mediaDevices.getUserMedia({ audio: false, video: cfg });
  let stream;
  try {
    stream = await withTimeout(get(videoCfg()), 20000, "请求相机权限");
  } catch (e) {
    if (isTimeout(e)) throw new Error("相机 20 秒没有响应：可能被其他应用或旧标签页占用，或当前浏览器不支持网页相机（内置浏览器常见）");
    try {
      if (S.deviceId) {
        S.deviceId = null;
        stream = await withTimeout(get(videoCfg()), 20000, "请求相机权限");
      } else if (!S.front) {
      S.front = true;
        stream = await withTimeout(get(videoCfg()), 20000, "请求相机权限");
      } else throw e;
    } catch (e2) {
      stopCamera();
      throw isTimeout(e2) ? new Error("相机 20 秒没有响应：可能被其他应用或旧标签页占用，或当前浏览器不支持网页相机（内置浏览器常见）") : e2;
    }
  }
  const track = stream.getVideoTracks()[0];
  S.track = track;
  const st = track.getSettings?.() || {};
  if (st.facingMode) S.front = st.facingMode === "user";
  if (st.deviceId) S.deviceId = st.deviceId;
  S.zoomCap = track.getCapabilities?.().zoom || null;
  S.zoomHW = false;
  S.zoom = clampZoom(S.zoomCap ? 1 : S.zoom);
  S.onTele = !!S.tele && !!S.deviceId && S.deviceId === S.tele;
  if (!S.front && !S.onTele && S.deviceId) S.wideId = S.deviceId;
  video.srcObject = stream;
  try {
    await withTimeout(video.play(), 8000, "启动预览");
  } catch (e) {
    console.warn("play() 没完成，继续等画面", e);
  }
  if (!video.videoWidth) {
    try {
      await withTimeout(new Promise((r) => (video.onloadedmetadata = r)), 10000, "等待相机出画面");
    } catch (e) {
      stopCamera();
      throw new Error("相机打开了但没有画面输出：多半被其他应用占用，或上个页面没释放");
    }
  }
  updateVideoTransform();
  await enumerateLenses();
  buildZoomUI();
  $("btnLens").hidden = S.lenses.length < 2;
}

async function enumerateLenses() {
  try {
    S.lenses = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && !/depth|infrared|ir\b/i.test(d.label));
  } catch {
    S.lenses = [];
  }
}

function clampZoom(z) {
  const cap = S.zoomCap;
  if (cap) {
    z = Math.min(cap.max, Math.max(cap.min, z));
    if (cap.step) z = cap.min + Math.round((z - cap.min) / cap.step) * cap.step;
    return +z.toFixed(3);
  }
  return Math.min(8, Math.max(1, z));
}

function buildZoomUI() {
  const cap = S.zoomCap;
  const cands = cap ? [0.5, 0.6, 0.8, 1, 1.5, 2, 3, 4, 5, 7, 10, 15, 20].filter((v) => v >= cap.min - 1e-6 && v <= cap.max + 1e-6) : [1, 2, 3, 5];
  S.presets = [...new Set(cands)].sort((a, b) => a - b);
  const bar = $("zoombar");
  bar.innerHTML = S.presets.map((v) => `<button class="zbtn" data-z="${v}">${fmtZoom(v)}</button>`).join("");
  bar.hidden = false;
  updateZoomUI();
}

function updateZoomUI() {
  const step = S.zoomCap?.step || 0.05;
  for (const b of document.querySelectorAll("#zoombar .zbtn")) {
    const v = +b.dataset.z;
    b.classList.toggle("on", Math.abs(v - S.zoom) < Math.max(step / 2, 0.01));
  }
}

function updateVideoTransform() {
  const digital = !S.zoomHW && S.zoom > 1.001;
  video.style.transform = `${S.front ? "scaleX(-1) " : ""}${digital ? `scale(${S.zoom})` : ""}`.trim();
}

async function applyHW(z) {
  if (NC) {
    try {
      await ncSetZoom(z);
      S.zoomHW = true;
    } catch (e) {
      console.warn("原生变焦失败", e);
    }
    if (!S.inFlight) setStatus();
    return;
  }
  const t = S.track;
  if (!t) return;
  try {
    await t.applyConstraints({ advanced: [{ zoom: z }] });
    if (S.track !== t) return; // 等待期间换了镜头
    S.zoomHW = true;
  } catch (e) {
    if (S.track !== t) return; // 失败是因为 track 已停掉，不是设备不支持
    console.warn("硬件变焦失败，改用数字变焦", e);
    S.zoomCap = null;
    S.zoomHW = false;
    S.zoom = clampZoom(S.zoom);
    buildZoomUI();
  }
  updateVideoTransform();
  if (!S.inFlight) setStatus();
}

// pinch 时频繁调用：硬件变焦节流 120ms，数字变焦立即生效
function setZoom(z, { immediate = false } = {}) {
  z = clampZoom(z);
  S.zoom = z;
  maybeAutoTele(z);
  if (S.zoomCap) {
    clearTimeout(setZoom.t);
    if (immediate) applyHW(z);
    else setZoom.t = setTimeout(() => applyHW(z), 120);
  } else S.zoomHW = false;
  updateZoomUI();
  updateVideoTransform();
  if (!S.inFlight) setStatus();
}

// ---------- 自动长焦 ----------
// 很多手机在 WebView 里会把广角、长焦列成两个独立摄像头，各报自己的 zoom 范围；
// 放大超过 TELE_AT 时切到长焦那颗（1x 就是光学放大），缩回 WIDE_AT 以下切回广角。
// 如果系统只给一个后置摄像头（逻辑多摄），zoom 范围会覆盖全程并由系统内部切镜头，这里什么都不用做。
function maybeAutoTele(z) {
  if (S.front || S.switching || performance.now() < S.teleLockUntil) return;
  if (S.onTele) {
    if (z < WIDE_AT && S.wideId && S.wideId !== S.deviceId) switchTo(S.wideId, "广角");
    return;
  }
  if (z < TELE_AT) return;
  if (S.tele) {
    if (S.tele !== S.deviceId) switchTo(S.tele, "长焦");
  } else if (!S.teleProbed && S.lenses.length >= 2) autoTele();
}

async function switchTo(deviceId, label) {
  if (S.switching || deviceId === S.deviceId) return;
  S.switching = true;
  clearTimeout(setZoom.t);
  const prev = S.deviceId;
  S.deviceId = deviceId;
  S.zoom = 1;
  try {
    await startCamera();
    const cap = S.zoomCap;
    toast(`${label} · ${cap ? `变焦 ${fmtZoom(cap.min)}–${fmtZoom(cap.max)}` : "数字变焦"}`, 2500);
  } catch (e) {
    S.deviceId = prev;
    try { await startCamera(); } catch {}
    toast(`切换${label}失败：${e.name || e.message}`, 3000);
  } finally {
    S.switching = false;
    S.teleLockUntil = performance.now() + 1500; // 换镜头后 zoom 归 1，别被还在进行的捏合立刻切回去
  }
}

// 逐个短暂打开其他后置摄像头读 zoom 能力。要先把当前相机停掉，多数手机不能同时开两颗。
async function probeCamera(deviceId) {
  let s;
  try {
    s = await withTimeout(
      navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: deviceId }, width: { ideal: 640 }, height: { ideal: 360 } } }),
      6000,
      "探测镜头",
    );
  } catch {
    return null;
  }
  const t = s.getVideoTracks()[0];
  try {
    const st = t.getSettings?.() || {};
    if (st.facingMode === "user") return null; // 前置
    const cap = t.getCapabilities?.().zoom || null;
    const label = S.lenses.find((d) => d.deviceId === deviceId)?.label || "";
    return { deviceId, label, cap };
  } finally {
    t.stop();
  }
}

async function autoTele() {
  S.teleProbed = true; // 只探一次，不管结果
  if (S.switching) return;
  S.switching = true;
  clearTimeout(setZoom.t);
  const prevId = S.deviceId, prevZoom = S.zoom;
  toast("正在检测长焦镜头…", 3000);
  stopCamera();
  const found = [];
  for (const id of S.lenses.map((d) => d.deviceId)) {
    if (id === prevId) continue;
    const r = await probeCamera(id);
    if (r) found.push(r);
  }
  // 优先看名字；没写名字的话，zoom 范围不从 1 起步的（天生放大）也当长焦
  const tele = found.find((r) => /tele|长焦|telephoto/i.test(r.label)) || found.find((r) => r.cap && r.cap.min > 1.05) || null;
  S.switching = false;
  if (tele) {
    S.tele = tele.deviceId;
    S.wideId = prevId;
    await switchTo(tele.deviceId, "长焦");
    return;
  }
  S.deviceId = prevId;
  S.zoom = prevZoom;
  try { await startCamera(); } catch {}
  S.teleLockUntil = performance.now() + 1500;
  toast(
    found.length ? `检测到 ${found.length + 1} 个后置摄像头但认不出长焦，可用 🔭 手动试` : "没有独立的长焦镜头，继续用硬件/数字变焦",
    3500,
  );
}

async function cycleLens() {
  const cams = S.lenses;
  if (cams.length < 2) return toast("只检测到 1 个摄像头");
  const i = cams.findIndex((d) => d.deviceId === S.deviceId);
  const next = cams[(i + 1) % cams.length];
  S.deviceId = next.deviceId;
  S.zoom = 1;
  S.teleLockUntil = performance.now() + 1500; // 手动选的镜头，别被自动长焦马上换掉
  try {
    await startCamera();
  } catch (e) {
    S.deviceId = null;
    await startCamera();
    return toast("切换镜头失败：" + (e.name || e.message));
  }
  const s = S.track?.getSettings?.() || {};
  toast(`${S.front ? "前置" : "后置"} ${(((i + 1) % cams.length) + 1)}/${cams.length} · ${s.width || "?"}×${s.height || "?"}${S.zoomCap ? ` · 变焦 ${fmtZoom(S.zoomCap.min)}–${fmtZoom(S.zoomCap.max)}` : ""}`, 3000);
}

// 双指捏合 + 双击 1x/2x
function bindGestures() {
  const g = $("gestures");
  const pts = new Map();
  let pinch = null, lastTap = 0, lastTapXY = [0, 0];
  const dist = () => {
    const [a, b] = [...pts.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  g.addEventListener("pointerdown", (e) => {
    g.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) pinch = { d0: dist(), z0: S.zoom };
  });
  g.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size >= 2) {
      const d = dist();
      if (d > 10) setZoom(pinch.z0 * (d / pinch.d0));
    }
  });
  const up = (e) => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (e.type === "pointerup" && pts.size === 0) {
      const now = performance.now();
      if (now - lastTap < 320 && Math.hypot(e.clientX - lastTapXY[0], e.clientY - lastTapXY[1]) < 40) {
        const two = S.presets.find((v) => v >= 1.9) ?? S.presets[S.presets.length - 1];
        setZoom(S.zoom > 1.5 ? 1 : two, { immediate: true });
        lastTap = 0;
      } else {
        lastTap = now;
        lastTapXY = [e.clientX, e.clientY];
      }
    }
  };
  g.addEventListener("pointerup", up);
  g.addEventListener("pointercancel", up);
}

// ---------- 主循环 ----------
let lastPose = 0, lastPix = 0, lastCls = 0, lastUI = 0, lastVideoT = -1, lastGuess = 0, poseFails = 0, lastPoseSeq = 0, lastPixSeq = 0;
function loop(now) {
  requestAnimationFrame(loop);
  if (!S.ready) return;
  let digital = false;
  if (NC) {
    // 原生预览：叠加层按原生给的画幅摆（和 PreviewView 一样居中 / 铺满）
    if (!S.nativeFrame || !ov.fit(S.nativeFrame, 1, S.fitCover)) return;
  } else {
    if (video.readyState < 2) return;
    digital = !S.zoomHW && S.zoom > 1.001;
    if (!ov.fit(video, digital ? S.zoom : 1, S.fitCover)) return;
  }
  S.crop = ov.crop; // 取景框实际露出的区域：全屏裁切或数字变焦时比整幅小，规则/分类/拍照都按它来
  if (NC) syncNativeCrop();

  if (NC) {
    // 原生约 10 fps 推关键点、约 4.5 fps 推缩略图；这里按原来的节奏消费，seq 没变就不重复算
    if (S.ncPoseSeq !== lastPoseSeq && now - lastPose >= 90) {
      lastPoseSeq = S.ncPoseSeq;
      lastPose = now;
      consumePose(S.ncPose);
    }
    if (S.ncPixSeq !== lastPixSeq && now - lastPix >= 450) {
      lastPixSeq = S.ncPixSeq;
      lastPix = now;
      consumePix(S.ncPix);
    }
  } else {
    if (cv.pose && now - lastPose >= 90 && video.currentTime !== lastVideoT) {
      lastVideoT = video.currentTime;
      lastPose = now;
      let res = null;
      try { res = cv.pose.detectForVideo(video, now); poseFails = 0; } catch (e) { console.warn(e); if (++poseFails === 3) cv.useCPU().catch(() => {}); }
      consumePose(res?.landmarks?.[0]);
    }
    if (now - lastPix >= 450) {
      lastPix = now;
      consumePix(analyzeFrame(video, S.front, S.crop));
    }
    if (cv.classifier && now - lastCls >= 3000 && !S.classifying) {
      lastCls = now;
      S.classifying = true;
      const run = () => {
        try { S.labels = classifyFrame(cv.classifier, video, S.front, S.crop); } catch (e) { console.warn("分类失败，关闭", e); cv.classifier = null; } finally { S.classifying = false; }
      };
      if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 1500 }); else setTimeout(run, 60);
    }
  }

  if (now - lastUI >= 250) {
    lastUI = now;
    updateScene();
    S.hints = evaluateRules({ ...S, person: S.personView });
    renderHints();
    maybeAdvice(now);
    if (now - S.fpsT > 1000) { S.fps = S.frames; S.frames = 0; S.fpsT = now; if (!S.inFlight) setStatus(); }
  }

  ov.draw(S);
}

// 一组关键点（整幅归一化、未镜像）→ 人物几何；没有人在画面里就清空
function consumePose(lms) {
  const W = NC ? S.nativeFrame.videoWidth : video.videoWidth, H = NC ? S.nativeFrame.videoHeight : video.videoHeight;
  S.person = lms ? normalizePose(lms, { front: S.front, W, H }) : null;
  S.personView = remapPerson(S.person, S.crop);
  if (S.person && S.selectedPose) {
    S.matchInfo = matchPose(S.person, S.selectedPose);
    S.match = r2(S.matchInfo.score);
  } else {
    S.match = null;
    S.matchInfo = null;
  }
  const now = performance.now();
  if (S.person && now - lastGuess > 700) {
    lastGuess = now;
    const b = bestPose(S.person);
    S.poseGuess = b ? { id: b.tpl.id, name: b.tpl.name, score: r2(b.m.score) } : null;
  } else if (!S.person) S.poseGuess = null;
  S.frames++;
}

// 一帧像素统计 → 光线方向 / 脸部逆光判断
function consumePix(pix) {
  S.pix = pix;
  // 有加速度计水平仪时，规则里"地平线歪"的判断也以它为准
  if (NC && pix && S.level != null) pix.horizon = { y: pix.horizon?.y ?? 0.5, tilt: -S.level, conf: 99, cover: 1, hide: pix.horizon?.hide };
  if (S.pix?.horizon) S.pix.horizon.hide = !!(S.personView && S.personView.height_ratio > 0.5); // 半身/特写里地平线没意义，肩线常被误判
  const f = S.personView?.face;
  if (S.pix && f) {
    S.faceLum = regionLum(f.x - f.r * 0.8, f.y - f.r * 0.8, f.x + f.r * 0.8, f.y + f.r * 0.8);
    S.bgLum = S.pix.border_lum;
    S.backlight = !!(S.faceLum != null && S.faceLum < S.bgLum * 0.55 && S.bgLum > 0.42);
  } else {
    S.faceLum = S.bgLum = null;
    S.backlight = false;
  }
}

// 数字变焦时，把人物坐标换算到用户实际看到的裁切区域
function remapPerson(p, crop) {
  if (!p || !crop) return p;
  const w = crop.x1 - crop.x0, h = crop.y1 - crop.y0;
  const rx = (x) => (x - crop.x0) / w, ry = (y) => (y - crop.y0) / h;
  return {
    ...p,
    box: { x0: rx(p.box.x0), y0: ry(p.box.y0), x1: rx(p.box.x1), y1: ry(p.box.y1) },
    cx: rx(p.cx), cy: ry(p.cy), head_top: ry(p.head_top), height_ratio: p.height_ratio / h,
    face: p.face ? { x: rx(p.face.x), y: ry(p.face.y), r: p.face.r / h } : null,
  };
}

function updateScene() {
  S.sceneGuess = guessScene({ labels: S.labels, pix: S.pix });
  S.scene = S.sceneUser === "自动" ? S.sceneGuess.scene : S.sceneUser;
  const auto = $("chip-自动");
  if (auto) {
    const g = S.sceneGuess;
    auto.textContent = g.scene === "通用" ? "✨ 自动" : `✨ 自动 → ${SCENE_ICON[g.scene]} ${g.scene}`;
    auto.title = g.why ? `识别依据：${g.why}` : "";
  }
  for (const el of document.querySelectorAll("#sceneChips .chip")) el.classList.toggle("on", el.dataset.scene === S.sceneUser);
}

// ---------- 规则提示渲染 ----------
function renderHints() {
  const el = $("hints");
  const top = S.hints.slice(0, 3);
  el.innerHTML = top.map((h) => `<span class="hint ${h.tone}">${esc(h.text)}</span>`).join("");
  const m = $("match");
  if (S.selectedPose && S.person && S.match != null) {
    m.hidden = false;
    $("matchFill").style.width = `${Math.round(S.match * 100)}%`;
    $("matchFill").className = "match-fill " + (S.match >= POSE_OK ? "ok" : S.match < POSE_OFF ? "off" : "mid");
    $("matchLabel").textContent =
      S.match >= POSE_OK ? `「${S.selectedPose.name}」到位 ✓ 可以拍` : `「${S.selectedPose.name}」贴合度 ${Math.round(S.match * 100)}%` + (S.match < POSE_OFF && S.matchInfo?.worst ? ` · 先调${S.matchInfo.worst}` : "");
  } else if (S.selectedPose) {
    m.hidden = false;
    $("matchFill").style.width = "0%";
    $("matchLabel").textContent = `「${S.selectedPose.name}」· 画面里没检测到人`;
  } else m.hidden = true;
}

// ---------- AI 实时建议 ----------
function signature() {
  const p = S.personView, q = (v, s) => Math.round(v * s);
  return [
    S.scene, p ? 1 : 0, p ? q(p.cx, 8) : 0, p ? q(p.height_ratio, 8) : 0,
    S.pix ? q(S.pix.brightness, 6) : 0, p && p.yaw.turned ? 1 : 0, S.selectedPose?.id || "",
    S.pix?.horizon ? q(S.pix.horizon.y, 5) : 0, S.backlight ? 1 : 0,
  ].join("|");
}

function buildPayload() {
  const p = S.personView, pix = S.pix;
  const state = {
    scene: S.scene,
    scene_guess: S.sceneGuess.scene === "通用" ? null : `${S.sceneGuess.scene}（依据：${S.sceneGuess.why || "标签"}）`,
    image_labels: S.labels.slice(0, 4).map((l) => `${l.name} ${l.score.toFixed(2)}`),
    brightness: pix ? r2(pix.brightness) : null,
    light_from: pix?.light_dir,
    palette: pix ? pix.palette.map((c) => `${c.name} ${Math.round(c.ratio * 100)}%`) : [],
    sky_ratio: pix?.sky_ratio, green_ratio: pix?.green_ratio, warm_ratio: pix?.warm_ratio,
    horizon: pix?.horizon ? { y: pix.horizon.y, tilt_deg: pix.horizon.tilt, confident: pix.horizon.conf > 1.2 } : null,
    zoom: S.zoom > 1.001 ? S.zoom : 1,
    person: p
      ? {
          present: true,
          cx: r2(p.cx), cy: r2(p.cy), height_ratio: r2(p.height_ratio), head_top: r2(p.head_top),
          head_turn: p.yaw.turned ? `头转向画面${p.yaw.dir === "right" ? "右" : "左"}侧` : "面向镜头",
          face_lum: S.faceLum, background_lum: S.bgLum, backlit: S.backlight,
          lower_body_visible: p.lowerVisible,
          pose_guess: S.poseGuess,
        }
      : { present: false },
    selected_pose: S.selectedPose ? { id: S.selectedPose.id, name: S.selectedPose.name, match: S.match, worst_part: S.matchInfo?.worst } : null,
  };
  return {
    state,
    hints: S.hints.slice(0, 4).map((h) => h.text),
    scene: S.scene,
    selectedPose: S.selectedPose ? { id: S.selectedPose.id, name: S.selectedPose.name, match: S.match } : null,
    recent: S.recent,
    availablePoses: POSES.map((p) => ({ id: p.id, name: p.name, tags: p.tags.filter((t) => t !== "自拍").join("/") })),
  };
}

async function maybeAdvice(now) {
  if (!S.ready || (!S.hasKey && !S.mock) || S.muted || S.inFlight) return;
  const sig = signature();
  if (sig !== S.lastSig) { S.lastSig = sig; S.stableSince = now; }
  const stable = now - S.stableSince;
  const since = now - S.lastCall;
  if (!(S.force ? since > 1200 : stable > 2500 && since > 7000)) return;
  S.force = false;
  S.inFlight = true;
  S.lastCall = now;
  setStatus("思考中…");
  try {
    const r = await runAdvice(buildPayload());
    if (!r.ok) { banner(r.error, r.timeout ? 8000 : 6000); return; }
    const d = r.data;
    S.advice = d;
    S.adviceAt = performance.now();
    S.recent = [d.headline, ...S.recent].slice(0, 3);
    renderAdvice();
    speakAdvice(d);
  } catch (e) {
    banner("网络错误：" + e.message, 4000);
  } finally {
    S.inFlight = false;
    setStatus();
  }
}

// ---------- 语音播报（本地 TTS，不联网）----------
// APK 用系统 TextToSpeech（小米自带中文引擎），网页版用浏览器 speechSynthesis。念的是 AI 给的建议文字
async function speakAdvice(a) {
  if (!S.voice || S.muted || !a) return;
  const text = [a.headline, ...(a.tips || [])].filter(Boolean).join("。");
  if (!text) return;
  if (NC) {
    try {
      await ncSpeak(text);
    } catch (e) {
      console.warn("语音播报失败", e);
      banner("⚠ 语音播报不可用：" + ncError(e), 5000);
      S.voice = false;
      $("btnVoice").classList.remove("on");
    }
    return;
  }
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-CN";
    u.rate = 1.05;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch (e) {
    console.warn("语音播报失败", e);
  }
}

function stopVoice() {
  if (NC) ncStopSpeak().catch(() => {});
  else try { speechSynthesis.cancel(); } catch {}
}

function renderAdvice() {
  const a = S.advice;
  if (!a) return;
  const card = $("advice");
  card.className = "advice " + (a.tone || "tip");
  card.hidden = false;
  $("adviceHead").textContent = a.headline || "";
  $("adviceTips").innerHTML = (a.tips || []).map((t) => `<span>${esc(t)}</span>`).join("");
  let poseLine = "";
  if (a.pose_id) {
    const tpl = POSES.find((p) => p.id === a.pose_id);
    if (tpl) poseLine = `<button class="pose-chip" data-pose="${tpl.id}">🧍 试试「${esc(tpl.name)}」</button>`;
  }
  if (a.pose_free) poseLine += `<span class="pose-free">${esc(a.pose_free)}</span>`;
  $("advicePose").innerHTML = poseLine;
}

// ---------- UI 构建 ----------
function buildUI() {
  if (S.uiBuilt) return;
  S.uiBuilt = true;
  const chips = $("sceneChips");
  chips.innerHTML = SCENES.map((s) => `<button class="chip${s === "自动" ? " on" : ""}" id="chip-${s}" data-scene="${s}">${SCENE_ICON[s]} ${s}</button>`).join("");
  chips.addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (!b) return;
    S.sceneUser = b.dataset.scene;
    S.force = true;
    updateScene();
  });

  $("advice").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pose]");
    if (b) selectPose(b.dataset.pose);
  });
  $("zoombar").addEventListener("click", (e) => {
    const b = e.target.closest("[data-z]");
    if (b) setZoom(+b.dataset.z, { immediate: true });
  });

  const toggle = (id, key) =>
    $(id).addEventListener("click", () => {
      S[key] = !S[key];
      $(id).classList.toggle("on", S[key]);
    });
  toggle("btnGrid", "showGrid");
  toggle("btnSkel", "showSkel");
  toggle("btnHorizon", "showHorizon");
  const applyFit = () => {
    document.body.classList.toggle("cover", S.fitCover);
    $("btnFit").classList.toggle("on", S.fitCover);
    $("btnFit").title = S.fitCover ? "画幅：全屏铺满（裁两侧）(A)" : "画幅：整幅 4:3，上下留边 (A)";
    if (NC) ncSetFit(S.fitCover).catch(() => {});
  };
  $("btnFit").addEventListener("click", () => {
    S.fitCover = !S.fitCover;
    localStorage.setItem("pc.fitCover", S.fitCover ? "1" : "0");
    applyFit();
    toast(S.fitCover ? "全屏取景：铺满屏幕，拍下的是中间那条" : "整幅 4:3：看到的就是拍到的", 2000);
  });
  applyFit();
  $("btnFlip").addEventListener("click", async () => {
    S.front = !S.front;
    S.deviceId = null;
    S.zoom = 1;
    await startCamera();
    toast(S.front ? "前置 · 自拍练习" : "后置 · 拍别人");
  });
  $("btnLens").addEventListener("click", cycleLens);
  $("btnSettings").addEventListener("click", openSettings);
  $("settingsClose").addEventListener("click", () => ($("settingsSheet").hidden = true));
  $("setEye").addEventListener("click", () => {
    const k = $("setKey");
    const show = k.type === "password";
    k.type = show ? "text" : "password";
    $("setEye").textContent = show ? "隐藏" : "显示";
  });
  $("btnTest").addEventListener("click", testSettings);
  $("btnSave").addEventListener("click", saveSettings);
  $("btnMute").addEventListener("click", () => {
    S.muted = !S.muted;
    $("btnMute").classList.toggle("on", S.muted);
    if (S.muted) {
      $("advice").hidden = true;
      stopVoice();
    }
    setStatus();
    toast(S.muted ? "已暂停 AI 实时建议" : "AI 实时建议已恢复", 1600);
  });
  $("btnShutter").addEventListener("click", () => capture());
  // 远程快门：APK 里音量键 / 耳机线控由原生抛成这个事件
  window.addEventListener("photocoachShutter", () => capture());
  $("btnVoice").classList.toggle("on", S.voice);
  const applyQuality = () => {
    $("btnQuality").classList.toggle("on", S.captureMode !== "preview");
    $("btnQuality").title = `成片：${modeOf().name}（${modeOf().desc}）。点切换 (Q)`;
  };
  if (!NC) $("btnQuality").hidden = true;
  // 纯净取景：隐藏界面只留预览，用系统截图或快门取图
  const setClean = (on) => {
    document.body.classList.toggle("clean", on);
    $("btnClean").classList.toggle("on", on);
    $("btnExitClean").hidden = !on;
    if (on) toast("纯净取景：界面已隐藏，系统截图或按快门取图，✕ 退出", 2600);
  };
  $("btnClean").addEventListener("click", () => setClean(!document.body.classList.contains("clean")));
  $("btnExitClean").addEventListener("click", () => setClean(false));
  applyQuality();
  $("btnQuality").addEventListener("click", async () => {
    const i = MODES.findIndex((m) => m.id === S.captureMode);
    S.captureMode = MODES[(i + 1) % MODES.length].id;
    localStorage.setItem("pc.captureMode", S.captureMode);
    applyQuality();
    const m = modeOf();
    toast(`成片：${m.name} · ${m.desc}`, 2600);
    // 厂商 AI 要在绑定相机时开关，切换后重绑一次
    try {
      const r = await ncSetProcessing(S.captureMode === "full+");
      S.processing = r.processing || "standard";
      if (!S.inFlight) setStatus();
    } catch (e) {
      console.warn("切换处理方式失败", e);
    }
  });
  $("btnVoice").addEventListener("click", () => {
    S.voice = !S.voice;
    localStorage.setItem("pc.voice", S.voice ? "1" : "0");
    $("btnVoice").classList.toggle("on", S.voice);
    if (S.voice) {
      toast("语音播报已开：AI 建议会念出来", 2200);
      if (S.advice) speakAdvice(S.advice);
    } else stopVoice();
  });
  $("reviewClose").addEventListener("click", () => ($("reviewSheet").hidden = true));
  $("reviewToggle").addEventListener("click", () => {
    if (!review) return;
    review.show = !review.show;
    $("reviewToggle").textContent = review.show ? "叠加：开" : "叠加：关";
    drawReview();
  });
  $("reviewSave").addEventListener("click", saveReview);
  $("btnTimer").addEventListener("click", cycleTimer);
  updateTimerUI();
  $("btnInspire").addEventListener("click", () => inspire());
  $("btnLook").addEventListener("click", () => look("flash"));
  $("btnPoses").addEventListener("click", openPoseSheet);
  $("poseClose").addEventListener("click", () => ($("poseSheet").hidden = true));
  $("planClose").addEventListener("click", () => ($("planSheet").hidden = true));
  bindGestures();
  document.addEventListener("keydown", (e) => {
    if (e.key === "g") $("btnGrid").click();
    if (e.key === "s") $("btnSkel").click();
    if (e.key === "h") $("btnHorizon").click();
    if (e.key === "f") $("btnFlip").click();
    if (e.key === "a") $("btnFit").click();
    if (e.key === "t") $("btnTimer").click();
    if (e.key === "v") $("btnVoice").click();
    if (e.key === "q") $("btnQuality").click();
    if (e.key === "c") $("btnClean").click();
    if (e.key === "+" || e.key === "=") setZoom(S.zoom + 0.5);
    if (e.key === "-") setZoom(S.zoom - 0.5);
    if (e.key === " ") { e.preventDefault(); capture(); }
  });
  ["btnGrid", "btnSkel", "btnHorizon"].forEach((id) => $(id).classList.add("on"));
}

function selectPose(id) {
  S.selectedPose = id ? POSES.find((p) => p.id === id) || null : null;
  S.match = null; S.matchInfo = null;
  S.force = true;
  $("poseSheet").hidden = true;
  if (S.selectedPose) toast(`目标姿势：${S.selectedPose.name}`);
}

function openPoseSheet() {
  const list = $("poseList");
  const scene = S.scene === "通用" ? null : S.scene;
  const sorted = [...POSES].sort((a, b) => (scene && b.tags.includes(scene)) - (scene && a.tags.includes(scene)));
  list.innerHTML =
    `<button class="pose-item${S.selectedPose ? "" : " on"}" data-pose=""><div class="pose-mini none">✕</div><div><div class="pose-name">不用模板</div><div class="pose-desc">只看规则提示和 AI 建议</div></div></button>` +
    sorted
      .map((p) => {
        const rec = scene && p.tags.includes(scene) ? '<span class="rec">推荐</span>' : "";
        return `<button class="pose-item${S.selectedPose?.id === p.id ? " on" : ""}" data-pose="${p.id}"><canvas class="pose-mini" width="90" height="120" data-tpl="${p.id}"></canvas><div><div class="pose-name">${esc(p.name)} ${rec}</div><div class="pose-desc">${esc(p.tags.filter((t) => t !== "自拍").slice(0, 4).join(" · "))}</div></div></button>`;
      })
      .join("");
  for (const c of list.querySelectorAll("canvas[data-tpl]")) drawMini(c, POSES.find((p) => p.id === c.dataset.tpl));
  list.onclick = (e) => {
    const b = e.target.closest("[data-pose]");
    if (b) selectPose(b.dataset.pose);
  };
  $("poseSheet").hidden = false;
}

function drawMini(canvas, tpl) {
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const pts = ghostPoints(tpl, { W, H, anchor: { x: 0.5, y: 0.46 }, scale: 0.125 });
  ctx.strokeStyle = "rgba(255,255,255,0.85)";
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.beginPath();
  for (const [a, b] of GHOST_LINKS) {
    if (!pts[a] || !pts[b]) continue;
    ctx.moveTo(pts[a][0], pts[a][1]); ctx.lineTo(pts[b][0], pts[b][1]);
  }
  ctx.stroke();
  if (pts.nose) { ctx.beginPath(); ctx.arc(pts.nose[0], pts.nose[1] - 2, 7, 0, Math.PI * 2); ctx.stroke(); }
  for (const k in pts) { ctx.beginPath(); ctx.arc(pts[k][0], pts[k][1], 2.5, 0, Math.PI * 2); ctx.fillStyle = "#2ee6a0"; ctx.fill(); }
}

// 成片三档（🖼 按钮循环）：preview 缩图+锐化；full 全像素；full+ 全像素+厂商 AI
const MODES = [
  { id: "preview", name: "预览风", desc: "1440p · 锐化 + 对比度，接近取景器观感" },
  { id: "full", name: "全像素", desc: "系统静态图，1200 万 / 3200 万像素，色彩最「朴素」" },
  { id: "full+", name: "全像素+厂商AI", desc: "小米的 HDR/夜景多帧算法，肤色偏红、阴影发粉" },
];
const modeOf = () => MODES.find((m) => m.id === S.captureMode) || MODES[0];

// ---------- 拍照 ----------
// ---------- 倒计时拍照 ----------
const TIMERS = [0, 3, 5, 10];
let cd = null; // 倒计时进行中的句柄
function cycleTimer() {
  const i = TIMERS.indexOf(S.timer);
  S.timer = TIMERS[(i + 1) % TIMERS.length];
  localStorage.setItem("pc.timer", String(S.timer));
  updateTimerUI();
  toast(S.timer ? `倒计时 ${S.timer} 秒：按快门后倒数，再按一次取消` : "倒计时已关", 2200);
}
function updateTimerUI() {
  $("timerLabel").textContent = S.timer ? `${S.timer}s` : "倒计时";
  $("btnTimer").classList.toggle("on", S.timer > 0);
}
// 轻轻"哔"一声：倒数每秒一下，拍的那一下高一点
let beepCtx = null;
function beep(final) {
  try {
    beepCtx = beepCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = beepCtx.createOscillator(), g = beepCtx.createGain();
    o.frequency.value = final ? 1320 : 880;
    g.gain.setValueAtTime(0.0001, beepCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.18, beepCtx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, beepCtx.currentTime + (final ? 0.25 : 0.12));
    o.connect(g).connect(beepCtx.destination);
    o.start();
    o.stop(beepCtx.currentTime + (final ? 0.3 : 0.15));
  } catch {}
}
function runCountdown(seconds) {
  return new Promise((resolve) => {
    const el = $("countdown");
    let n = seconds;
    cd = { cancelled: false };
    const tick = () => {
      if (cd.cancelled) {
        el.hidden = true;
        cd = null;
        toast("已取消", 1000);
        resolve(false);
        return;
      }
      if (n <= 0) {
        el.hidden = true;
        cd = null;
        beep(true);
        resolve(true);
        return;
      }
      el.textContent = String(n);
      el.hidden = false;
      el.style.animation = "none";
      void el.offsetWidth;
      el.style.animation = "";
      beep(false);
      n--;
      setTimeout(tick, 1000);
    };
    tick();
  });
}

async function capture(opts = {}) {
  if (S.timer > 0 && !opts.now) {
    if (cd) {
      cd.cancelled = true; // 倒数中再按一次 = 取消
      return;
    }
    const ok = await runCountdown(S.timer);
    if (!ok) return;
  }
  if (NC) {
    if (capture.busy) return;
    capture.busy = true;
    document.body.classList.add("flash");
    setTimeout(() => document.body.classList.remove("flash"), 160);
    try {
      const snap = takeSnap();
      const r = await ncCapture({ save: true, crop: S.crop, thumbWidth: 1280, mode: S.captureMode });
      toast(`已存到相册 · PhotoCoach ${r.width}×${r.height} ${modeOf().name}`);
      if (r.thumb) showReviewThumb(r.thumb, snap);
    } catch (e) {
      banner("拍照失败：" + ncError(e), 6000);
    } finally {
      capture.busy = false;
    }
    return;
  }
  const w = video.videoWidth, h = video.videoHeight;
  if (!w) return;
  // 拍到的就是取景框里看到的那块（全屏取景 / 数字变焦时是整幅的居中裁切），整幅可见时就是整幅
  const crop = S.crop;
  let sx = 0, sy = 0, sw = w, sh = h;
  if (crop) { sx = crop.x0 * w; sy = crop.y0 * h; sw = (crop.x1 - crop.x0) * w; sh = (crop.y1 - crop.y0) * h; }
  const snap = takeSnap();
  const c = $("snap");
  c.width = Math.round(sw); c.height = Math.round(sh);
  const ctx = c.getContext("2d");
  if (S.front) { ctx.translate(sw, 0); ctx.scale(-1, 1); }
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
  showReview(c, snap);
  const filename = `photo-coach-${new Date().toISOString().replace(/[:.]/g, "-")}.jpg`;
  c.toBlob(async (blob) => {
    if (NATIVE) {
      try {
        await savePhotoNative(blob, filename);
        toast(`已存到相册 · PhotoCoach ${Math.round(sw)}×${Math.round(sh)}`);
      } catch (e) {
        banner("保存失败：" + (e.message || e), 6000);
      }
      return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 8000);
    toast(`已保存到「下载」${Math.round(sw)}×${Math.round(sh)}`);
  }, "image/jpeg", 0.92);
  document.body.classList.add("flash");
  setTimeout(() => document.body.classList.remove("flash"), 160);
}

// ---------- 拍后复盘：原图 + 幽灵姿势 + 你的骨架 + 匹配分 ----------
// 快门那一刻的分析结果快照（拍完人可能已经动了）
function takeSnap() {
  const c = S.crop;
  return {
    person: S.person, matchInfo: S.matchInfo, match: S.match, selectedPose: S.selectedPose, backlight: S.backlight,
    hints: [...(S.hints || [])].sort((a, b) => (a.prio || 9) - (b.prio || 9)).slice(0, 3),
    frameW: NC ? S.nativeFrame.videoWidth : video.videoWidth, frameH: NC ? S.nativeFrame.videoHeight : video.videoHeight,
    crop: c ? { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 } : null,
  };
}

let review = null; // { base: canvas|img, snap, show }
function showReviewThumb(dataUrl, snap) {
  const img = new Image();
  img.onload = () => showReview(img, snap);
  img.src = dataUrl;
}

function showReview(base, snap) {
  review = { base, snap, show: true };
  $("reviewToggle").textContent = "叠加：开";
  const pose = snap.selectedPose;
  $("reviewMeta").textContent = pose ? `${pose.name} · 匹配 ${snap.match == null ? "—" : Math.round(snap.match * 100) + "%"}` : "没选姿势，只画骨架";
  $("reviewHints").textContent = "当时提示：" + (snap.hints.length ? snap.hints.map((h) => (typeof h === "string" ? h : h.text || h.msg || "")).filter(Boolean).join("；") : "无");
  drawReview();
  $("reviewSheet").hidden = false;
}

// 把预览时的叠加层按同样的坐标关系画到照片上：照片 = 画面里 crop 那一块，所以变换只是平移 + 缩放
function drawReview() {
  if (!review) return;
  const { base, snap, show } = review;
  const c = $("reviewCanvas");
  c.width = base.width || base.naturalWidth;
  c.height = base.height || base.naturalHeight;
  const ctx = c.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(base, 0, 0, c.width, c.height);
  if (!show) return;
  const FW = snap.frameW, FH = snap.frameH, cr = snap.crop || { x0: 0, y0: 0, x1: 1, y1: 1 };
  const sx = c.width / ((cr.x1 - cr.x0) * FW), sy = c.height / ((cr.y1 - cr.y0) * FH);
  const r = new Overlay(c);
  r.dpr = 1;
  r.vw = FW; r.vh = FH; r.elW = c.width; r.elH = c.height; r.u = 1 / sx;
  const Sd = { ...S, ...snap };
  r.ctx.setTransform(sx, 0, 0, sy, -cr.x0 * FW * sx, -cr.y0 * FH * sy);
  if (Sd.selectedPose) r.ghost(Sd);
  if (Sd.person) r.skeleton(Sd);
  // 左上角标：姿势 + 分数
  r.ctx.setTransform(1, 0, 0, 1, 0, 0);
  const fs = Math.max(14, Math.round(c.width / 34));
  r.ctx.font = `600 ${fs}px system-ui, sans-serif`;
  const label = Sd.selectedPose ? `${Sd.selectedPose.name}${Sd.match == null ? "" : "  " + Math.round(Sd.match * 100) + "%"}` : "";
  if (label) {
    const w = r.ctx.measureText(label).width;
    r.ctx.fillStyle = "rgba(0,0,0,0.45)";
    r.ctx.fillRect(fs * 0.6, fs * 0.6, w + fs, fs * 1.5);
    r.ctx.fillStyle = "#fff";
    r.ctx.textBaseline = "middle";
    r.ctx.fillText(label, fs * 1.1, fs * 1.4);
    r.ctx.textBaseline = "alphabetic";
  }
}

function saveReview() {
  if (!review) return;
  $("reviewCanvas").toBlob(async (blob) => {
    const name = `photo-coach-${new Date().toISOString().replace(/[:.]/g, "-")}-review.jpg`;
    if (NATIVE) {
      try {
        await savePhotoNative(blob, name);
        toast("对比图已存到相册");
      } catch (e) {
        banner("保存失败：" + (e.message || e), 6000);
      }
      return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 8000);
    toast("对比图已保存到「下载」");
  }, "image/jpeg", 0.92);
}

// ---------- 灵感方案 ----------
async function inspire() {
  if (!S.hasKey && !S.mock) return banner(NATIVE ? "先点右侧 ⚙️ 配置模型" : "先在 config.json 填 apiKey，或用 MOCK=1 启动");
  openPlan('<div class="spinner"></div><div class="center">AI 正在出方案…</div>');
  try {
    const r = await runInspire(buildPayload());
    if (!r.ok) return openPlan(`<div class="err">${esc(r.error)}</div>`);
    const plan = r.data;
    if (plan._raw) return openPlan(`<div class="plan-text">${esc(plan.raw || plan.title)}</div>`);
    const poses = (plan.poses || []).map((p, i) => `<div class="plan-pose"><div class="pp-name">${i + 1}. ${esc(p.name)}</div><div>✓ ${esc(p.how)}</div>${p.avoid ? `<div class="pp-avoid">✗ ${esc(p.avoid)}</div>` : ""}</div>`).join("");
    const shots = (plan.shots || []).map((s) => `<li>${esc(s)}</li>`).join("");
    openPlan(`
      <h3>${esc(plan.title || "拍摄方案")}</h3>
      <div class="plan-row"><b>📍 机位</b>${esc(plan.position || "")}</div>
      <div class="plan-row"><b>💡 用光</b>${esc(plan.light || "")}</div>
      <div class="plan-sub">三个姿势 · 由易到难</div>${poses}
      <div class="plan-sub">三个镜头</div><ul class="plan-shots">${shots}</ul>
      <div class="plan-pitfall">⚠ ${esc(plan.pitfall || "")}</div>
      <div class="meta">${plan.ms}ms</div>`);
  } catch (e) {
    openPlan(`<div class="err">${esc(e.message)}</div>`);
  }
}

// ---------- 让模型直接看图（两个模型都支持图片输入） ----------
async function look(model = "flash") {
  if (!S.allowImage) return banner("config.json 里 allowImage 为 false");
  if (!S.hasKey && !S.mock) return banner("先在 config.json 填 apiKey");
  let image;
  if (NC) {
    // 原生：让系统出一张全像素图，只要缩略图，不存相册
    const r = await ncCapture({ save: false, thumbWidth: 512, crop: S.crop });
    image = r.thumb;
  } else {
    const w = 512, h = Math.round((512 * video.videoHeight) / video.videoWidth);
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    if (S.front) { ctx.scale(-1, 1); ctx.drawImage(video, -w, 0, w, h); } else ctx.drawImage(video, 0, 0, w, h);
    image = c.toDataURL("image/jpeg", 0.72);
  }
  openPlan('<div class="spinner"></div><div class="center">模型正在看这张取景…</div>');
  try {
    const r = await runLook({ image, model });
    if (!r.ok) return openPlan(`<div class="err">${esc(r.error)}</div>`);
    openPlan(`
      <h3>👁 ${esc(r.data.model || (model === "pro" ? "方案模型" : "建议模型"))} 看了一眼</h3>
      <div class="plan-text">${esc(r.data.text).replace(/\n/g, "<br>")}</div>
      ${model === "pro" ? "" : '<button class="wide" id="lookPro">让方案模型再看一次（更细）</button>'}
      <div class="meta">${esc(r.data.model || "")} · ${r.data.ms}ms</div>`);
    const b = $("lookPro");
    if (b) b.onclick = () => look("pro");
  } catch (e) {
    openPlan(`<div class="err">${esc(e.message)}</div>`);
  }
}

// ---------- 设置面板：API Key / 模型 ----------
function formValues() {
  return {
    apiKey: $("setKey").value.trim(), baseUrl: $("setBaseUrl").value.trim(),
    flashModel: $("setFlash").value.trim(), proModel: $("setPro").value.trim(),
    flashThinking: $("setFlashThinking").value, proThinking: $("setProThinking").value,
    allowImage: $("setAllowImage").checked,
    noKey: $("setNoKey").checked,
    timeoutMs: (parseInt($("setTimeout").value, 10) || 40) * 1000,
  };
}
async function openSettings() {
  $("settingsSheet").hidden = false;
  $("setTest").hidden = true;
  $("setCur").textContent = "读取中…";
  const r = await getSettings();
  if (!r.ok) {
    $("setCur").textContent = "后端未响应";
    $("setTest").hidden = false;
    $("setTest").innerHTML = `<div class="err">${esc(r.error)}</div>`;
    return;
  }
  const c = r.data;
  $("setCur").textContent = c.hasKey ? `当前 key：${c.keyMasked}${c.keyFromEnv ? "（来自环境变量）" : ""}` : "尚未配置 key";
  $("setKey").value = "";
  $("setKey").placeholder = c.hasKey ? `已保存 ${c.keyMasked}，留空则不改` : "粘贴 API Key";
  $("setBaseUrl").value = c.baseUrl || "";
  $("setFlash").value = c.flash || "";
  $("setPro").value = c.pro || "";
  $("setFlashThinking").value = c.flashThinking || "disabled";
  $("setProThinking").value = c.proThinking || "enabled";
  $("setAllowImage").checked = !!c.allowImage;
  $("setNoKey").checked = !!c.noKey;
  $("setTimeout").value = Math.round((c.timeoutMs || 40000) / 1000);
}
async function testSettings() {
  const btn = $("btnTest");
  btn.disabled = true; btn.textContent = "测试中…";
  const out = $("setTest");
  out.hidden = false;
  out.innerHTML = '<div class="spinner"></div>';
  // 识图测试：发一张随机纯色图，看模型答不答得上来
  const colors = [["红色", [220, 40, 40]], ["绿色", [40, 180, 80]], ["蓝色", [50, 100, 220]], ["黄色", [230, 200, 40]]];
  const [name, rgb] = colors[Math.floor(Math.random() * colors.length)];
  const c = document.createElement("canvas");
  c.width = c.height = 48;
  const ctx = c.getContext("2d");
  ctx.fillStyle = `rgb(${rgb.join(",")})`;
  ctx.fillRect(0, 0, 48, 48);
  const v = formValues();
  const r = await runTest({ ...v, image: c.toDataURL("image/jpeg", 0.9) });
  btn.disabled = false; btn.textContent = "测试连接";
  if (!r.ok) return (out.innerHTML = `<div class="err">${esc(r.error)}</div>`);
  const R = r.data.results || {};
  const line = (label, x) => (!x ? "" : x.ok ? `<div class="ok">✓ ${esc(label)}：${x.ms}ms${x.reply ? " · 回复 " + esc(x.reply) : ""}</div>` : `<div class="err">✗ ${esc(label)}：${esc(x.error)}</div>`);
  let img = "";
  if (R.image) {
    const hit = (R.image.reply || "").includes(name);
    img = R.image.ok
      ? `<div class="${hit ? "ok" : "warn"}">${hit ? "✓" : "△"} 识图：模型说「${esc(R.image.reply)}」（实际是${name}）</div>`
      : `<div class="warn">△ 识图不可用：${esc(R.image.error)}</div>`;
  }
  out.innerHTML = line(`实时建议 ${v.flashModel || "（接口默认）"}`, R.flash) + line(`灵感方案 ${v.proModel || "（接口默认）"}`, R.pro) + img;
}
async function saveSettings() {
  const btn = $("btnSave");
  btn.disabled = true;
  const v = formValues();
  if (!v.apiKey) delete v.apiKey; // 留空 = 不改
  const r = await saveSettingsApi(v);
  btn.disabled = false;
  if (!r.ok) {
    $("setTest").hidden = false;
    $("setTest").innerHTML = `<div class="err">${esc(r.error)}</div>`;
    return;
  }
  toast(r.data.hasKey ? "已保存，AI 功能开启" : "已保存（没有 key，也没勾本地模型）");
  $("settingsSheet").hidden = true;
  await applyConfig(await loadConfig());
  setStatus();
  if (S.hasKey && !S.muted) {
    S.force = true;
    banner("AI 已就绪：画面稳定几秒后会出现建议；💡 灵感可用", 5000);
  }
}

function openPlan(html) {
  $("planBody").innerHTML = html;
  $("planSheet").hidden = false;
}

boot();
