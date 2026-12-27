// 视觉层：MediaPipe（姿态 + 场景分类）+ 纯像素分析（亮度九宫格、主色、天空/绿色/暖色占比、地平线）。
import { PoseLandmarker, ImageClassifier, FilesetResolver } from "/vendor/vision_bundle.mjs";

const POSE_URL = "/vendor/models/pose_landmarker_lite.task";
const CLS_URL = "/vendor/models/efficientnet_lite0.tflite";

// 带超时的 Promise：超时后若原 Promise 后来完成，顺手关掉避免泄漏
const withTimeout = (p, ms, label) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      p.then((v) => { try { v?.close?.(); } catch {} }).catch(() => {});
      reject(new Error(`${label}超时（${Math.round(ms / 1000)}s）`));
    }, ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });

export async function createCV(onProgress = () => {}) {
  onProgress("加载视觉运行时…");
  const vision = await withTimeout(FilesetResolver.forVisionTasks("/vendor/wasm"), 30000, "加载 WASM 运行时");
  const poseOpts = {
    runningMode: "VIDEO",
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    outputSegmentationMasks: false,
  };
  const make = (delegate) => PoseLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: POSE_URL, delegate }, ...poseOpts });
  onProgress("加载姿态模型…（首次要编译 WASM，约 5–20 秒，之后有缓存）");
  let pose = null;
  try {
    pose = await withTimeout(make("GPU"), 25000, "GPU 初始化");
  } catch (e) {
    console.warn("GPU 不可用，改用 CPU 跑姿态模型", e);
    try {
      pose = await withTimeout(make("CPU"), 60000, "CPU 初始化");
    } catch (e2) {
      console.error("姿态模型加载失败，继续但不带姿态检测", e2);
    }
  }
  let classifier = null;
  if (pose) {
    onProgress("加载场景分类模型…");
    try {
      classifier = await withTimeout(
        ImageClassifier.createFromOptions(vision, { baseOptions: { modelAssetPath: CLS_URL, delegate: "CPU" }, maxResults: 5, scoreThreshold: 0.04 }),
        30000,
        "场景分类模型"
      );
    } catch (e) {
      console.warn("场景分类模型不可用，跳过", e);
    }
  }
  onProgress(pose ? "就绪" : "姿态模型不可用，继续（只有规则和建议）");
  const api = {
    pose,
    classifier,
    delegate: pose ? "GPU" : "none",
    // GPU 推理在部分机型上会在 detectForVideo 阶段才报错：连续失败后切到 CPU
    async useCPU() {
      if (!api.pose || api.delegate === "CPU") return;
      console.warn("切换姿态模型到 CPU");
      api.pose.close();
      api.pose = await withTimeout(make("CPU"), 60000, "CPU 初始化");
      api.delegate = "CPU";
    },
  };
  return api;
}

// ---------- 场景分类 ----------
const CLS = 224; // EfficientNet-Lite0 的输入尺寸
const clsCanvas = document.createElement("canvas");
clsCanvas.width = clsCanvas.height = CLS;
const clsCtx = clsCanvas.getContext("2d", { willReadFrequently: true });

// crop：数字变焦时只分析可见区域（归一化坐标），让规则和分类都基于用户实际看到的画面
function cropRect(video, crop) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!crop) return { sx: 0, sy: 0, sw: vw, sh: vh };
  return { sx: crop.x0 * vw, sy: crop.y0 * vh, sw: (crop.x1 - crop.x0) * vw, sh: (crop.y1 - crop.y0) * vh };
}

export function classifyFrame(classifier, video, front, crop = null) {
  const { sx: cx, sy: cy, sw: cw, sh: ch } = cropRect(video, crop);
  const side = Math.min(cw, ch);
  const sx = cx + (cw - side) / 2, sy = cy + (ch - side) / 2;
  clsCtx.save();
  if (front) {
    clsCtx.scale(-1, 1);
    clsCtx.drawImage(video, sx, sy, side, side, -CLS, 0, CLS, CLS);
  } else {
    clsCtx.drawImage(video, sx, sy, side, side, 0, 0, CLS, CLS);
  }
  clsCtx.restore();
  const cats = classifier.classify(clsCanvas) || [];
  return cats
    .map((c) => ({ name: String(c.categoryName || c.displayName || "").split(",")[0].trim().toLowerCase(), score: c.score }))
    .filter((c) => c.name && !/^[a-z]?\d+$/.test(c.name)); // 过滤没有标签名的 index
}

// ---------- 像素分析 ----------
const AW = 96, AH = 54;
const ac = document.createElement("canvas");
ac.width = AW; ac.height = AH;
const actx = ac.getContext("2d", { willReadFrequently: true });
let gray = new Float32Array(AW * AH);
const DIR = ["左上", "上", "右上", "左", "正中偏上", "右", "左下", "下", "右下"];
const r2 = (v) => Math.round(v * 100) / 100;
const hex = (r, g, b) => "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h, s: s * 100, l: l * 100 };
}
function colorName(r, g, b) {
  const { h, s, l } = rgbToHsl(r, g, b);
  if (l < 18) return "黑";
  if (l > 88) return "白";
  if (s < 14) return l > 60 ? "浅灰" : "灰";
  const names = [[15, "红"], [40, "橙"], [65, "黄"], [95, "黄绿"], [150, "绿"], [195, "青"], [240, "蓝"], [290, "紫"], [330, "粉"], [361, "红"]];
  const base = names.find(([hh]) => h < hh)[1];
  const pre = l < 35 ? "深" : l > 70 ? "浅" : "";
  return pre + base;
}

function kmeans(samples, k, iters) {
  const cents = Array.from({ length: k }, (_, i) => samples[Math.floor((samples.length * (i + 0.5)) / k)].slice());
  for (let t = 0; t < iters; t++) {
    const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);
    for (const s of samples) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < k; i++) {
        const c = cents[i];
        const d = (s[0] - c[0]) ** 2 + (s[1] - c[1]) ** 2 + (s[2] - c[2]) ** 2;
        if (d < bd) { bd = d; bi = i; }
      }
      const S = sums[bi];
      S[0] += s[0]; S[1] += s[1]; S[2] += s[2]; S[3]++;
    }
    for (let i = 0; i < k; i++) if (sums[i][3]) cents[i] = [sums[i][0] / sums[i][3], sums[i][1] / sums[i][3], sums[i][2] / sums[i][3]];
  }
  const counts = new Array(k).fill(0);
  for (const s of samples) {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < k; i++) {
      const c = cents[i];
      const d = (s[0] - c[0]) ** 2 + (s[1] - c[1]) ** 2 + (s[2] - c[2]) ** 2;
      if (d < bd) { bd = d; bi = i; }
    }
    counts[bi]++;
  }
  return cents
    .map((c, i) => ({ hex: hex(...c), name: colorName(...c), ratio: counts[i] / samples.length }))
    .sort((a, b) => b.ratio - a.ratio);
}

function detectHorizon(g, W, H, videoW, videoH) {
  const energy = new Float32Array(H), eL = new Float32Array(H), eR = new Float32Array(H);
  for (let y = 2; y < H - 2; y++) {
    for (let x = 1; x < W - 1; x++) {
      const e = Math.abs(g[(y + 2) * W + x] - g[(y - 2) * W + x]) + Math.abs(g[(y + 1) * W + x] - g[(y - 1) * W + x]);
      energy[y] += e;
      if (x < W / 3) eL[y] += e; else if (x >= (2 * W) / 3) eR[y] += e;
    }
  }
  const sm = (a) => { const b = new Float32Array(H); for (let y = 1; y < H - 1; y++) b[y] = (a[y - 1] + a[y] + a[y + 1]) / 3; return b; };
  const sE = sm(energy), sL = sm(eL), sR = sm(eR);
  const y0 = Math.floor(H * 0.12), y1 = Math.ceil(H * 0.88);
  const best = (a) => { let bi = y0, bv = -1; for (let y = y0; y < y1; y++) if (a[y] > bv) { bv = a[y]; bi = y; } return bi; };
  const by = best(sE);
  let mean = 0; for (let y = y0; y < y1; y++) mean += sE[y]; mean /= y1 - y0;
  // 覆盖率：最佳行上有多少比例的列真的有强边缘（排除室内杂物造成的假地平线）
  let cover = 0;
  for (let x = 0; x < W; x++) if (Math.abs(g[(by + 1) * W + x] - g[(by - 1) * W + x]) > 14) cover++;
  cover /= W;
  const conf = (sE[by] / (mean + 1e-6)) * cover;
  const dy = (best(sR) - best(sL)) * (videoH / H), dx = (2 / 3) * videoW;
  const tilt = (Math.atan2(dy, dx) * 180) / Math.PI;
  return { y: by / H, tilt: Math.abs(tilt) < 25 ? r2(tilt) : 0, conf: r2(conf), cover: r2(cover) };
}

// 返回画面统计（已按自拍镜像换算成用户看到的画面；crop 为数字变焦时的可见区域）
export function analyzeFrame(video, front, crop = null) {
  if (!video.videoWidth) return null;
  const { sx, sy, sw, sh } = cropRect(video, crop);
  actx.save();
  if (front) { actx.scale(-1, 1); actx.drawImage(video, sx, sy, sw, sh, -AW, 0, AW, AH); }
  else actx.drawImage(video, sx, sy, sw, sh, 0, 0, AW, AH);
  actx.restore();
  return analyzePixels(actx.getImageData(0, 0, AW, AH).data, video.videoWidth, video.videoHeight);
}

// 对一张 AW×AH 的 RGBA 像素图做统计。网页版喂的是 video 缩略图；原生模式（APK）由 FrameAnalyzer 把
// 可见区域缩成同样 96×54 的 RGB 推过来，算法只有这一份。regionW/regionH 是被分析区域在原始画面里的像素尺寸，只用来算地平线倾角。
export function analyzePixels(d, regionW, regionH) {
  const grid = new Float32Array(9), gcnt = new Float32Array(9);
  let sky = 0, green = 0, warm = 0, sum = 0, topN = 0, borderSum = 0, borderN = 0;
  const samples = [];
  for (let y = 0; y < AH; y++) {
    for (let x = 0; x < AW; x++) {
      const i = (y * AW + x) * 4;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[y * AW + x] = l;
      sum += l;
      const gi = Math.min(2, Math.floor(y / (AH / 3))) * 3 + Math.min(2, Math.floor(x / (AW / 3)));
      grid[gi] += l; gcnt[gi]++;
      if (y < AH / 3) { topN++; if (b > r + 8 && b > 90 && b >= g) sky++; }
      if (g > r + 12 && g > b + 12) green++;
      if (r > b + 25 && r > 80) warm++;
      if (x < AW * 0.12 || x >= AW * 0.88 || y < AH * 0.12 || y >= AH * 0.88) { borderSum += l; borderN++; }
      if ((y * AW + x) % 19 === 0) samples.push([r, g, b]);
    }
  }
  const n = AW * AH;
  const gridN = Array.from(grid, (v, i) => r2(v / gcnt[i] / 255));
  let bi = 0; for (let i = 1; i < 9; i++) if (gridN[i] > gridN[bi]) bi = i;
  const brightness = r2(sum / n / 255);
  return {
    brightness, grid: gridN, light_dir: DIR[bi], light_cell: bi,
    palette: kmeans(samples, 3, 8),
    sky_ratio: r2(sky / topN), green_ratio: r2(green / n), warm_ratio: r2(warm / n),
    border_lum: r2(borderSum / borderN / 255),
    horizon: detectHorizon(gray, AW, AH, regionW, regionH),
  };
}

// 取画面某块区域的平均亮度（归一化坐标），用来判断脸部是否逆光
export function regionLum(x0, y0, x1, y1) {
  const ax = Math.max(0, Math.min(AW - 1, Math.floor(x0 * AW))), bx = Math.max(ax + 1, Math.min(AW, Math.ceil(x1 * AW)));
  const ay = Math.max(0, Math.min(AH - 1, Math.floor(y0 * AH))), by = Math.max(ay + 1, Math.min(AH, Math.ceil(y1 * AH)));
  let s = 0, c = 0;
  for (let y = ay; y < by; y++) for (let x = ax; x < bx; x++) { s += gray[y * AW + x]; c++; }
  return c ? r2(s / c / 255) : null;
}
