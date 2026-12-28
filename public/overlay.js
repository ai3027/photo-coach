// 取景器叠加层：三分网格、地平线、用户骨架、幽灵姿势人。
import { ghostPoints, GHOST_LINKS, CONNECTIONS, LM, KEYS, MIRROR_KEY } from "./poses.js";

const OK = "rgba(46, 230, 160,";
const WARN = "rgba(255, 180, 60,";
const SKEL = "rgba(90, 210, 255,";

export class Overlay {
  constructor(canvas) {
    this.c = canvas;
    this.ctx = canvas.getContext("2d");
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
  }

  // 让画布坐标 = 视频像素坐标，并复刻 video 的 object-fit：默认 contain（整幅 4:3 画面都露出来，和原生相机默认一致），
  // cover 是全屏取景（裁掉两侧）；zoom>1 时再按数字变焦居中裁切。
  // 返回的 crop 是"用户实际看到的那块"（归一化），规则层和拍照都按它来；整幅都可见时为 null。
  fit(video, zoom = 1, cover = false) {
    const elW = this.c.clientWidth, elH = this.c.clientHeight;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!elW || !elH || !vw || !vh) return false;
    const pw = Math.round(elW * this.dpr), ph = Math.round(elH * this.dpr);
    if (this.c.width !== pw || this.c.height !== ph) { this.c.width = pw; this.c.height = ph; }
    const base = cover ? Math.max(elW / vw, elH / vh) : Math.min(elW / vw, elH / vh);
    const scale = base * zoom;
    this.vw = vw; this.vh = vh; this.elW = elW; this.elH = elH;
    this.u = 1 / scale; // 1 个 CSS 像素对应的视频像素数
    this.ctx.setTransform(this.dpr * scale, 0, 0, this.dpr * scale, (this.dpr * (elW - vw * scale)) / 2, (this.dpr * (elH - vh * scale)) / 2);
    const cw = Math.min(vw, elW / scale), ch = Math.min(vh, elH / scale); // 屏幕上露出的视频区域（视频像素）
    this.crop = cw < vw - 0.5 || ch < vh - 0.5
      ? { x0: (vw - cw) / 2 / vw, y0: (vh - ch) / 2 / vh, x1: (vw + cw) / 2 / vw, y1: (vh + ch) / 2 / vh }
      : null;
    return true;
  }

  draw(S) {
    const { ctx } = this;
    if (!this.vw) return;
    ctx.clearRect(-this.elW, -this.elH, this.vw + 2 * this.elW, this.vh + 2 * this.elH);
    if (S.showGrid) this.grid();
    if (S.showHorizon) {
      const h = S.pix?.horizon, close = !!(S.personView && S.personView.height_ratio > 0.5); // 半身/特写里地平线没意义
      // 有加速度计水平仪（原生）就用它定角度：可靠；高度位置用图像找到的地平线，没有就画在中间
      if (S.level != null && !close) this.horizon({ y: h && h.conf > 1.2 ? h.y : 0.5, tilt: -S.level, conf: 99, level: true });
      else if (h && h.conf > 1.2 && !h.hide) this.horizon(h);
    }
    if (S.selectedPose) this.ghost(S);
    if (S.showSkel && S.person) this.skeleton(S);
  }

  grid() {
    const { ctx, vw, vh, u } = this;
    ctx.lineWidth = u;
    ctx.strokeStyle = "rgba(255,255,255,0.32)";
    ctx.beginPath();
    for (let i = 1; i < 3; i++) {
      ctx.moveTo((vw * i) / 3, 0); ctx.lineTo((vw * i) / 3, vh);
      ctx.moveTo(0, (vh * i) / 3); ctx.lineTo(vw, (vh * i) / 3);
    }
    ctx.stroke();
  }

  horizon(h) {
    const { ctx, vw, vh, u } = this;
    const t = Math.tan((h.tilt * Math.PI) / 180);
    const y = h.y * vh;
    const straight = Math.abs(h.tilt) < 2.5;
    ctx.lineWidth = 2 * u;
    ctx.strokeStyle = straight ? OK + "0.9)" : WARN + "0.95)";
    ctx.setLineDash([10 * u, 8 * u]);
    ctx.beginPath();
    ctx.moveTo(0, y - t * (vw / 2));
    ctx.lineTo(vw, y + t * (vw / 2));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `${12 * u}px system-ui, sans-serif`;
    ctx.fillStyle = straight ? OK + "1)" : WARN + "1)";
    ctx.fillText(h.level ? (straight ? "水平 ✓" : `手机歪 ${Math.abs(h.tilt).toFixed(0)}°`) : straight ? "地平线 ✓" : `地平线歪 ${Math.abs(h.tilt).toFixed(0)}°`, 10 * u, y - 8 * u);
  }

  ghost(S) {
    const { ctx, u } = this;
    const tpl = S.selectedPose;
    const m = S.matchInfo || {};
    const pts = ghostPoints(tpl, { person: S.person, swap: !!m.swap, flip: !!m.flip, W: this.vw, H: this.vh, anchor: { x: 0.5, y: 0.56 }, scale: 0.12 });
    const upx = S.person ? S.person.torsoN * this.vh : 0.12 * this.vh; // 单位像素
    // 连线
    ctx.lineWidth = 4 * u;
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.setLineDash([9 * u, 7 * u]);
    ctx.lineCap = "round";
    ctx.beginPath();
    for (const [a, b] of GHOST_LINKS) {
      if (!pts[a] || !pts[b]) continue;
      ctx.moveTo(pts[a][0], pts[a][1]); ctx.lineTo(pts[b][0], pts[b][1]);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    // 头
    if (pts.nose) {
      ctx.beginPath();
      ctx.arc(pts.nose[0], pts.nose[1] - 0.1 * upx, 0.22 * upx, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,255,255,0.5)";
      ctx.lineWidth = 3 * u;
      ctx.stroke();
    }
    // 关节：有人时按贴合程度上色
    for (const k of KEYS) {
      if (!pts[k]) continue;
      let color = "rgba(255,255,255,0.8)";
      if (S.person && S.person.pts[k] && S.person.pts[k].v > 0.5 && S.match != null) {
        const tp = tpl.pts[m.swap ? MIRROR_KEY[k] : k];
        if (tp) {
          const x = m.flip ? -tp[0] : tp[0];
          const d = Math.hypot(S.person.pts[k].x - x, S.person.pts[k].y - tp[1]);
          color = d < 0.35 ? OK + "0.95)" : WARN + "0.95)";
        }
      }
      ctx.beginPath();
      ctx.arc(pts[k][0], pts[k][1], 5 * u, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    if (!S.person) {
      ctx.font = `${13 * u}px system-ui, sans-serif`;
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.textAlign = "center";
      ctx.fillText(`站到虚线人的位置，摆「${tpl.name}」`, this.vw / 2, (pts.la ? pts.la[1] : this.vh * 0.85) + 24 * u);
      ctx.textAlign = "left";
    }
  }

  skeleton(S) {
    const { ctx, u, vw, vh } = this;
    const p = S.person;
    const P = (k) => p.img[k];
    ctx.lineWidth = 2.5 * u;
    ctx.strokeStyle = SKEL + "0.9)";
    ctx.lineCap = "round";
    ctx.beginPath();
    for (const [a, b] of CONNECTIONS) {
      const ka = KEY_OF_LM[a], kb = KEY_OF_LM[b];
      const A = P(ka), B = P(kb);
      if (!A || !B || A[2] < 0.7 || B[2] < 0.7) continue; // 置信度低的点别连，偶尔会把线甩到画面外
      ctx.moveTo(A[0] * vw, A[1] * vh); ctx.lineTo(B[0] * vw, B[1] * vh);
    }
    ctx.stroke();
    for (const k of KEYS) {
      const q = P(k);
      if (!q || q[2] < 0.7) continue;
      ctx.beginPath();
      ctx.arc(q[0] * vw, q[1] * vh, 3 * u, 0, Math.PI * 2);
      ctx.fillStyle = SKEL + "1)";
      ctx.fill();
    }
    // 头
    const nose = P("nose");
    if (nose) {
      const sw = Math.hypot((p.img.ls[0] - p.img.rs[0]) * (vw / vh), p.img.ls[1] - p.img.rs[1]) * vh;
      ctx.beginPath();
      ctx.arc(nose[0] * vw, nose[1] * vh - 0.1 * sw, 0.3 * sw, 0, Math.PI * 2);
      ctx.strokeStyle = SKEL + "0.7)";
      ctx.lineWidth = 2 * u;
      ctx.stroke();
    }
    // 逆光提示：脸部一圈橙色
    if (S.backlight && p.face) {
      const r = p.face.r * vh * 1.6;
      const g = ctx.createRadialGradient(p.face.x * vw, p.face.y * vh, r * 0.6, p.face.x * vw, p.face.y * vh, r * 1.4);
      g.addColorStop(0, "rgba(255,160,40,0)");
      g.addColorStop(1, "rgba(255,160,40,0.45)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.face.x * vw, p.face.y * vh, r * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

const KEY_OF_LM = { 11: "ls", 12: "rs", 13: "le", 14: "re", 15: "lw", 16: "rw", 23: "lh", 24: "rh", 25: "lk", 26: "rk", 27: "la", 28: "ra" };
