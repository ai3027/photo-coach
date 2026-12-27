// 规则层：拿到结构化数据后 0 延迟给出提示。纯函数，方便单测。
// 所有 x/y 都是画面坐标（0..1），已按自拍镜像处理，所以"左/右"就是用户在屏幕上看到的左右。
import { POSE_OK, POSE_OFF } from "./poses.js";

const side = (dx) => (dx < 0 ? "左" : "右");

export function evaluateRules(S) {
  const out = [];
  const push = (id, text, prio, tone = "tip", extra = {}) => out.push({ id, text, prio, tone, ...extra });
  const p = S.person;
  const pix = S.pix;
  const tpl = S.selectedPose;

  // ---- 曝光 ----
  if (pix) {
    if (pix.brightness < 0.2) push("dark", "画面太暗，找光源或开夜景模式", 1, "warn");
    else if (pix.brightness > 0.86) push("bright", "画面过曝了，下拉曝光", 1, "warn");
    if (p && p.face && S.faceLum != null && S.bgLum != null) {
      if (S.faceLum < S.bgLum * 0.55 && S.bgLum > 0.42) push("backlight", "逆光了：开 HDR，或让人物脸转向光源", 1, "warn");
    }
  }

  // ---- 构图：地平线 ----
  if (pix && pix.horizon && pix.horizon.conf > 1.5 && !pix.horizon.hide) {
    const h = pix.horizon;
    if (Math.abs(h.tilt) > 3.5) push("tilt", `地平线歪了 ${Math.abs(h.tilt).toFixed(0)}°，摆正手机`, 2, "warn");
    else if (h.y > 0.42 && h.y < 0.58 && pix.sky_ratio > 0.12) push("horizon", "地平线在正中，放低到下三分之一多留天空", 3, "tip");
    else if (h.y < 0.2 && pix.sky_ratio > 0.3) push("horizon_low", "天空太多，地平线抬一点", 3, "tip");
  }

  // ---- 构图：人物位置 ----
  if (p) {
    const dx = p.cx - 0.5;
    if (Math.abs(dx) < 0.05) push("center", "人物太居中，往左或右挪到三分线", 3, "tip");
    else if (p.cx < 0.12 || p.cx > 0.88) push("edge", `人物快出画了，往${p.cx < 0.5 ? "右" : "左"}挪一点`, 2, "warn");
    if (p.height_ratio < 0.32 && p.lowerVisible) push("small", "人物太小：靠近一点，或点下方 2x / 双指放大", 2, "tip");
    if (p.head_top < 0.06) push("headroom", "头顶快贴边了，镜头抬高一点留空间", 2, "warn");
    if (p.head_top > 0.5) push("lowhead", "头顶留白太多，人物往下放或靠近", 4, "tip");

    // ---- 朝向 ----
    if (p.yaw.turned && !(tpl && tpl.turn)) {
      push("gaze", `人物看向画面${side(p.yaw.value)}侧，让她回看镜头更抓人`, 4, "tip");
    }

    // ---- 姿势 ----
    if (tpl && S.match != null) {
      if (S.match >= POSE_OK) push("pose_ok", `「${tpl.name}」到位了，可以拍`, 0, "good");
      else if (S.match < POSE_OFF) {
        const w = S.matchWorst;
        push("pose_off", w ? `离「${tpl.name}」还差一点：先调${w}` : `离「${tpl.name}」还差一点，对着虚线人摆`, 4, "tip");
      }
    }
  } else {
    push("nobody", "画面里没检测到人，走进取景框", 5, "info");
  }

  // 场景小提示（锦上添花）
  if (pix && S.sceneAuto === "日落" && !out.some((o) => o.id === "backlight")) push("golden", "黄金时刻：让阳光从侧后方打轮廓", 6, "info");
  if (pix && S.sceneAuto === "夜景" && !out.some((o) => o.id === "dark")) push("night", "夜景找霓虹或橱窗当光源，别站路灯正下方", 6, "info");

  out.sort((a, b) => a.prio - b.prio);
  return out;
}

// 场景推断：分类标签 + 像素统计
const LABEL_MAP = [
  [/seashore|coast|sandbar|cliff|promontory|lakeshore|lakeside|boathouse|pier|dock|breakwater|wreck/i, "海边"],
  [/alp|mountain|valley|volcanic|canyon|geyser|coral reef/i, "户外"],
  [/park bench|forest|garden|meadow|greenhouse|farm|field|orchard|vineyard|birdhouse|fountain/i, "公园"],
  [/street|sidewalk|crosswalk|traffic light|street sign|building facade|shopfront|bookstore|mall|bakery|diner|barbershop|cinema|tobacco shop|toyshop|church|castle|palace|monastery|mosque/i, "街头"],
  [/cafe|coffee shop|restaurant|dining table|living room|bedroom|kitchen|office|sofa|bookcase|desk|refrigerator|stove/i, "室内"],
  [/cup|coffee mug|teapot|plate|menu|espresso|cappuccino|croissant|bagel|pretzel|pizza|salad|ice cream/i, "咖啡店"],
  [/sunrise|sunset|dawn|dusk/i, "日落"],
];

export function guessScene({ labels = [], pix } = {}) {
  for (const l of labels) {
    for (const [re, scene] of LABEL_MAP) if (re.test(l.name)) return { scene, from: "label", why: l.name };
  }
  if (pix) {
    const { sky_ratio: sky, warm_ratio: warm, green_ratio: green, brightness } = pix;
    if (brightness < 0.22) return { scene: "夜景", from: "pix", why: "整体很暗" };
    if (sky > 0.3 && warm > 0.28) return { scene: "日落", from: "pix", why: "暖色天空" };
    if (sky > 0.32) return { scene: "户外", from: "pix", why: "大片天空" };
    if (green > 0.3) return { scene: "公园", from: "pix", why: "大片绿色" };
  }
  return { scene: "通用", from: "none", why: "" };
}

export const SCENES = ["自动", "户外", "日落", "夜景", "室内", "咖啡店", "街头", "海边", "公园"];
export const SCENE_ICON = { 自动: "✨", 通用: "✨", 户外: "⛰️", 日落: "🌇", 夜景: "🌃", 室内: "🏠", 咖啡店: "☕", 街头: "🏙️", 海边: "🏖️", 公园: "🌳" };
