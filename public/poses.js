// 姿势模板库 + 匹配算法（纯函数，不依赖 DOM）。
// 坐标约定：以髋中心为原点，躯干长（肩中点到髋中点）为 1 单位；x 向右（观看者视角），y 向下。
// 关节键名用人物自己的左右，但坐标按"正面面对镜头时观看者看到的画面"来写：人物左肩出现在画面右侧 → x 为正。

export const LM = {
  NOSE: 0, L_EYE: 2, R_EYE: 5, L_EAR: 7, R_EAR: 8,
  L_SHOULDER: 11, R_SHOULDER: 12, L_ELBOW: 13, R_ELBOW: 14, L_WRIST: 15, R_WRIST: 16,
  L_HIP: 23, R_HIP: 24, L_KNEE: 25, R_KNEE: 26, L_ANKLE: 27, R_ANKLE: 28,
};

export const KEYS = ["nose", "ls", "rs", "le", "re", "lw", "rw", "lh", "rh", "lk", "rk", "la", "ra"];
const KEY_TO_LM = { nose: 0, ls: 11, rs: 12, le: 13, re: 14, lw: 15, rw: 16, lh: 23, rh: 24, lk: 25, rk: 26, la: 27, ra: 28 };
export const MIRROR_KEY = { nose: "nose", ls: "rs", rs: "ls", le: "re", re: "le", lw: "rw", rw: "lw", lh: "rh", rh: "lh", lk: "rk", rk: "lk", la: "ra", ra: "la" };
const GROUP = { nose: "head", ls: "head", rs: "head", le: "arm", re: "arm", lw: "arm", rw: "arm", lh: "hip", rh: "hip", lk: "leg", rk: "leg", la: "leg", ra: "leg" };
const GROUP_NAME = { head: "肩和头", arm: "手臂", hip: "重心", leg: "腿" };
// 手臂决定大多数姿势，权重最高；单关节偏差超过 0.6 躯干长就算完全不像
const GROUP_WEIGHT = { arm: 5, head: 1, hip: 1, leg: 1 };
const JOINT_CAP = 0.6;
export const POSE_OK = 0.7; // 到位
export const POSE_OFF = 0.4; // 明显不像

// 骨架连线（MediaPipe 索引）
export const CONNECTIONS = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];

const BASE = {
  nose: [0, -1.45], ls: [0.42, -1], rs: [-0.42, -1], le: [0.55, -0.5], re: [-0.55, -0.5], lw: [0.6, 0.05], rw: [-0.6, 0.05],
  lh: [0.3, 0], rh: [-0.3, 0], lk: [0.3, 0.8], rk: [-0.3, 0.8], la: [0.32, 1.6], ra: [-0.32, 1.6],
};
const ALL = ["户外", "日落", "夜景", "室内", "咖啡店", "街头", "海边", "公园"];
const T = (id, name, tags, over, extra = {}) => ({ id, name, tags, pts: { ...BASE, ...over }, ...extra });

export const POSES = [
  T("stand", "自然站立", ALL, {}),
  T("hip", "单手叉腰", ALL, { re: [-0.85, -0.45], rw: [-0.42, -0.05], rh: [-0.34, 0], nose: [0.08, -1.45] }),
  T("peace", "举手比耶", [...ALL, "自拍"], { re: [-1.0, -0.75], rw: [-0.6, -1.5] }),
  T("lookback", "侧身回眸", ["户外", "日落", "街头", "海边", "公园", "夜景"], {
    ls: [0.18, -1], rs: [-0.18, -1], lh: [0.14, 0], rh: [-0.14, 0], nose: [0.45, -1.5],
    re: [-0.5, -0.45], rw: [-0.3, -0.05], le: [0.3, -0.5], lw: [0.25, 0.05], lk: [0.2, 0.8], rk: [-0.25, 0.85], la: [0.25, 1.6], ra: [-0.3, 1.65],
  }, { turn: true }),
  T("sunblock", "手遮阳光", ["户外", "日落", "海边", "公园", "街头"], { re: [-0.9, -1.05], rw: [-0.2, -1.85], nose: [0, -1.5] }),
  T("crossarms", "双手抱臂", ["街头", "室内", "咖啡店", "夜景", "公园"], { le: [0.62, -0.25], re: [-0.62, -0.25], lw: [-0.3, -0.55], rw: [0.3, -0.55], ls: [0.4, -1], rs: [-0.4, -1] }),
  T("walk", "行走抓拍", ["街头", "户外", "公园", "海边", "日落"], {
    lk: [-0.3, 0.8], la: [-0.32, 1.6], rk: [0.1, 0.5], ra: [0.05, 1.2],
    le: [0.65, -0.5], lw: [0.5, 0.0], re: [-0.65, -0.55], rw: [-0.55, -0.05],
  }),
  T("chin", "托腮沉思", ["室内", "咖啡店", "日落", "夜景", "海边"], { re: [-0.7, 0.0], rw: [-0.25, -1.25], le: [0.5, -0.45], lw: [0.3, 0.1] }, { upperOnly: true }),
  T("cheers", "举双手欢呼", ["海边", "户外", "日落", "公园"], { le: [0.9, -1.7], lw: [0.75, -2.7], re: [-0.9, -1.7], rw: [-0.75, -2.7] }),
  T("pocket", "一手插兜", ["街头", "室内", "咖啡店", "夜景", "公园"], { le: [0.55, -0.45], lw: [0.3, -0.05], nose: [0.06, -1.45], lh: [0.36, 0] }),
  T("hair", "轻拨头发", ["日落", "街头", "室内", "咖啡店", "海边", "夜景"], { re: [-1.0, -0.95], rw: [-0.45, -1.6] }),
  T("handsback", "双手背后", ["公园", "户外", "海边", "室内", "咖啡店"], { le: [0.6, -0.5], re: [-0.6, -0.5], lw: [0.2, 0.1], rw: [-0.2, 0.1], nose: [0, -1.42] }),
  T("lean", "侧身倚靠", ["街头", "室内", "咖啡店", "夜景", "海边"], {
    ls: [0.42, -1.1], rs: [-0.42, -0.9], le: [0.6, -0.4], lw: [0.65, 0.1], re: [-0.7, -0.5], rw: [-0.5, 0.0],
    lk: [0.1, 0.8], rk: [-0.35, 0.85], la: [-0.1, 1.6], ra: [0.15, 1.6],
  }),
];

// 把 MediaPipe 的 33 个关键点归一化。front=true 时按镜像画面计算（自拍预览是镜像的）。
export function normalizePose(lms, { front = false, W = 1, H = 1 } = {}) {
  const P = (i) => {
    const m = lms[i];
    if (!m) return null;
    const x = front ? 1 - m.x : m.x;
    return { x, y: m.y, v: m.visibility == null ? 1 : m.visibility };
  };
  const vis = (p, t = 0.3) => p && p.v > t;
  const ls = P(LM.L_SHOULDER), rs = P(LM.R_SHOULDER), lh = P(LM.L_HIP), rh = P(LM.R_HIP);
  if (!vis(ls) || !vis(rs)) return null;
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const shC = mid(ls, rs);
  const ar = W / H;
  let hipC, torsoN;
  if (vis(lh) && vis(rh)) {
    hipC = mid(lh, rh);
    torsoN = Math.hypot((shC.x - hipC.x) * ar, shC.y - hipC.y);
  } else {
    // 只看到上半身：用肩宽估算（肩宽 ≈ 0.84 躯干）
    torsoN = Math.hypot((ls.x - rs.x) * ar, ls.y - rs.y) / 0.84;
    hipC = { x: shC.x, y: shC.y + torsoN };
  }
  if (!(torsoN > 0.01)) return null;
  const pts = {};
  const img = {};
  for (const k of KEYS) {
    const p = P(KEY_TO_LM[k]);
    if (!p) continue;
    pts[k] = { x: ((p.x - hipC.x) * ar) / torsoN, y: (p.y - hipC.y) / torsoN, v: p.v };
    img[k] = [p.x, p.y, p.v];
  }
  // 外接框（可见点）
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const m of lms) {
    if ((m.visibility ?? 1) < 0.5) continue;
    const x = front ? 1 - m.x : m.x;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (m.y < y0) y0 = m.y; if (m.y > y1) y1 = m.y;
  }
  const nose = P(LM.NOSE);
  const yaw = headYaw(lms, { front, ar, shoulderW: Math.hypot((ls.x - rs.x) * ar, ls.y - rs.y) });
  return {
    pts, img, hipC, shC, torsoN,
    box: { x0, y0, x1, y1 },
    cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, height_ratio: y1 - y0, width_ratio: x1 - x0,
    head_top: y0,
    face: nose ? { x: nose.x, y: nose.y, r: 0.3 * torsoN } : null,
    lowerVisible: !!(vis(P(LM.L_KNEE)) || vis(P(LM.R_KNEE))),
    yaw,
  };
}

// 头部朝向：正值 = 鼻子偏向画面右侧。|value|>0.35 视为明显侧转。
export function headYaw(lms, { front = false, ar = 1, shoulderW = 0.3 } = {}) {
  const g = (i) => (lms[i] ? { x: front ? 1 - lms[i].x : lms[i].x, y: lms[i].y, v: lms[i].visibility ?? 1 } : null);
  const nose = g(LM.NOSE), le = g(LM.L_EAR), re = g(LM.R_EAR);
  if (!nose) return { value: 0, turned: false, dir: "front" };
  const both = le && re && le.v > 0.5 && re.v > 0.5;
  if (both) {
    const dist = Math.abs(le.x - re.x) * ar; // 换算成和肩宽同一尺度
    const mid = (le.x + re.x) / 2;
    const value = dist > 1e-4 ? (nose.x - mid) * ar / (0.5 * dist) : 0;
    // 两耳距离远小于肩宽 → 接近侧脸
    const profile = shoulderW > 0 && dist / shoulderW < 0.18;
    return { value: Math.max(-2, Math.min(2, value)), turned: Math.abs(value) > 0.35 || profile, dir: profile ? (nose.x > mid ? "right" : "left") : Math.abs(value) > 0.35 ? (value > 0 ? "right" : "left") : "front" };
  }
  const side = le && le.v > 0.5 ? "right" : re && re.v > 0.5 ? "left" : null;
  if (!side) return { value: 0, turned: false, dir: "front" };
  // 只看到一只耳朵 → 明显侧脸，鼻子朝向可见耳朵那一侧
  const ear = side === "right" ? le : re;
  const value = nose.x >= ear.x ? 1.2 : -1.2;
  return { value, turned: true, dir: value > 0 ? "right" : "left" };
}

// 四种对齐方式：原样 / 翻面（前置摄像头的镜像画面）/ 换手（另一只手做动作）/ 换手+翻面
function scoreAgainst(person, pts, swap, flip) {
  let sum = 0, n = 0;
  let wsum = 0, wtotal = 0;
  const groups = {};
  for (const k of KEYS) {
    const tp = swap ? pts[MIRROR_KEY[k]] : pts[k];
    if (!tp) continue;
    const up = person.pts[k];
    if (!up || up.v < 0.5) continue;
    const dx = up.x - (flip ? -tp[0] : tp[0]);
    const dy = up.y - tp[1];
    const d = Math.hypot(dx, dy);
    sum += d; n++;
    const g = GROUP[k];
    groups[g] = groups[g] || { s: 0, n: 0 };
    groups[g].s += d; groups[g].n++;
    const w = GROUP_WEIGHT[g];
    wsum += w * Math.max(0, 1 - d / JOINT_CAP);
    wtotal += w;
  }
  if (n < 4) return { score: 0, dist: 9, swap, flip, worst: null, per: {} };
  const dist = sum / n;
  const per = {};
  let worst = null;
  for (const g in groups) {
    per[g] = groups[g].s / groups[g].n;
    if (!worst || per[g] > per[worst]) worst = g;
  }
  return {
    score: wtotal ? wsum / wtotal : 0,
    dist, swap, flip,
    worst: worst && per[worst] > 0.35 ? GROUP_NAME[worst] : null,
    per,
  };
}

// 返回 {score, swap, flip, worst, dist}：score 0..1；swap/flip 是最匹配的对齐方式（画幽灵人时要用）；worst 是差距最大的部位
export function matchPose(person, tpl) {
  let best = null;
  for (const swap of [false, true]) {
    for (const flip of [false, true]) {
      const r = scoreAgainst(person, tpl.pts, swap, flip);
      if (!best || r.dist < best.dist) best = r;
    }
  }
  return best;
}

export function bestPose(person, tags) {
  let best = null;
  for (const tpl of POSES) {
    if (tags && tags !== "自动" && !tpl.tags.includes(tags) && tpl.tags.length < 9) continue;
    const m = matchPose(person, tpl);
    if (!best || m.dist < best.m.dist) best = { tpl, m };
  }
  return best;
}

// 模板点 → 视频像素坐标。有人时贴着人的髋中心和躯干长；没人时画在 anchor 处。swap/flip 要和 matchPose 的结果一致。
export function ghostPoints(tpl, { person = null, swap = false, flip = false, W, H, anchor = { x: 0.5, y: 0.6 }, scale = 0.13 }) {
  const out = {};
  let ox, oy, u; // 原点像素、单位像素
  if (person) {
    ox = person.hipC.x * W; oy = person.hipC.y * H; u = person.torsoN * H;
  } else {
    ox = anchor.x * W; oy = anchor.y * H; u = scale * H;
  }
  for (const k of KEYS) {
    const p = swap ? tpl.pts[MIRROR_KEY[k]] : tpl.pts[k];
    if (!p) continue;
    const x = flip ? -p[0] : p[0];
    out[k] = [ox + x * u, oy + p[1] * u];
  }
  return out;
}

// 模板骨架线（键名）
export const GHOST_LINKS = [["ls", "rs"], ["ls", "le"], ["le", "lw"], ["rs", "re"], ["re", "rw"], ["ls", "lh"], ["rs", "rh"], ["lh", "rh"], ["lh", "lk"], ["lk", "la"], ["rh", "rk"], ["rk", "ra"]];
