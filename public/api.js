// 双模式接口层：
// - 浏览器模式：经 Node 后端（server.js）代理，key 在服务端
// - 原生模式（Capacitor APK）：直连模型接口，key 存本机 localStorage
import { adviceMessages, inspireMessages, lookMessages } from "/prompts.js";
import { chat, extractJSON } from "/model.js";

export const NATIVE = typeof window !== "undefined" && typeof window.Capacitor?.isNativePlatform === "function" && window.Capacitor.isNativePlatform();

export const DEFAULTS = {
  apiKey: "",
  baseUrl: "", // 不设默认：⚙️ 里填 OpenAI 兼容接口地址，如 http://192.168.1.10:8080/v1
  flashModel: "", // 实时建议模型；llama.cpp 这类单模型服务可留空
  proModel: "", // 灵感方案模型
  flashThinking: "disabled",
  proThinking: "enabled",
  allowImage: true,
  timeoutMs: 40000,
  noKey: false, // 本地部署模型（llama.cpp / vLLM 等 OpenAI 兼容服务），不需要 key
};
const KEY = "photoCoach.settings";
export const maskKey = (k) => (!k ? "" : k.length <= 8 ? "****" : k.slice(0, 4) + "…" + k.slice(-4));

export function getLocalSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}
export function setLocalSettings(s) {
  localStorage.setItem(KEY, JSON.stringify(s));
  return getLocalSettings();
}

export const BACKEND_MSG = "后端没响应：DSH 在后台可能被冻结了，切回 DSH 一下再试；或在 设置 › 后台运行 里开保活";

// ---------- 浏览器模式：带超时的 fetch ----------
export async function fetchJSON(path, body, timeoutMs = 25000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(path, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok && !data.error, data, error: data.error || (r.ok ? "" : `HTTP ${r.status}`) };
  } catch (e) {
    const timeout = e?.name === "AbortError";
    return { ok: false, timeout, error: timeout ? BACKEND_MSG : "网络错误：" + (e?.message || e) };
  } finally {
    clearTimeout(t);
  }
}

// ---------- 配置 ----------
export async function loadConfig(timeoutMs = 4000) {
  if (NATIVE) {
    const s = getLocalSettings();
    return { hasKey: !!s.apiKey || !!s.noKey, mock: false, allowImage: s.allowImage, backendDown: false };
  }
  const r = await fetchJSON("/api/config", null, timeoutMs);
  if (!r.ok) return { hasKey: false, mock: false, allowImage: true, backendDown: true };
  return { hasKey: !!r.data.hasKey, mock: !!r.data.mock, allowImage: !!r.data.allowImage, backendDown: false };
}

export async function getSettings() {
  if (NATIVE) {
    const s = getLocalSettings();
    return { ok: true, data: { hasKey: !!s.apiKey || !!s.noKey, keyMasked: maskKey(s.apiKey), keyFromEnv: false, noKey: !!s.noKey, baseUrl: s.baseUrl, timeoutMs: s.timeoutMs, flash: s.flashModel, pro: s.proModel, flashThinking: s.flashThinking, proThinking: s.proThinking, allowImage: s.allowImage, native: true } };
  }
  return fetchJSON("/api/settings", null, 6000);
}

export async function saveSettings(body) {
  if (NATIVE) {
    const cur = getLocalSettings();
    const next = { ...cur };
    if (typeof body.apiKey === "string" && body.apiKey.trim()) next.apiKey = body.apiKey.trim();
    for (const k of ["baseUrl", "flashModel", "proModel"]) if (typeof body[k] === "string" && body[k].trim()) next[k] = body[k].trim().replace(/\/+$/, "");
    for (const k of ["flashThinking", "proThinking"]) if (body[k] === "enabled" || body[k] === "disabled") next[k] = body[k];
    if (typeof body.allowImage === "boolean") next.allowImage = body.allowImage;
    if (typeof body.noKey === "boolean") next.noKey = body.noKey;
    const tms = Number(body.timeoutMs);
    if (body.timeoutMs != null && body.timeoutMs !== "" && Number.isFinite(tms)) next.timeoutMs = Math.max(5000, Math.min(600000, tms));
    setLocalSettings(next);
    return { ok: true, data: { hasKey: !!next.apiKey || next.noKey, keyMasked: maskKey(next.apiKey) } };
  }
  return fetchJSON("/api/settings", body, 8000);
}

// ---------- 业务调用 ----------
const now = () => Date.now();

export async function runAdvice(payload) {
  if (!NATIVE) return fetchJSON("/api/advice", payload);
  const s = getLocalSettings();
  const t = now();
  try {
    const out = await chat(s, s.flashModel, adviceMessages(payload), { maxTokens: 320, temperature: 0.4, thinking: s.flashThinking });
    const parsed = extractJSON(out.content);
    const data = parsed && typeof parsed.headline === "string"
      ? { ...parsed, tips: Array.isArray(parsed.tips) ? parsed.tips.filter((x) => typeof x === "string").slice(0, 2) : [], ms: now() - t }
      : { headline: (out.content || "").trim().slice(0, 60) || "换个角度试试", tips: [], pose_id: null, pose_free: null, tone: "tip", ms: now() - t };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export async function runInspire(payload) {
  if (!NATIVE) return fetchJSON("/api/inspire", payload, 45000);
  const s = getLocalSettings();
  const t = now();
  try {
    const out = await chat(s, s.proModel, inspireMessages(payload), { maxTokens: 1200, temperature: 0.6, thinking: s.proThinking });
    const parsed = extractJSON(out.content);
    const data = parsed && Array.isArray(parsed.poses) ? { ...parsed, ms: now() - t } : { title: "拍摄方案", raw: (out.content || "").trim(), _raw: true, ms: now() - t };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export async function runLook({ image, model = "flash" }) {
  if (!NATIVE) return fetchJSON("/api/look", { image, model }, 45000);
  const s = getLocalSettings();
  const t = now();
  try {
    const msgs = lookMessages("");
    msgs[1].content.unshift({ type: "image_url", image_url: { url: image } });
    const usePro = model === "pro";
    const out = await chat(s, usePro ? s.proModel : s.flashModel, msgs, { maxTokens: 500, temperature: 0.4, jsonMode: false, thinking: usePro ? s.proThinking : s.flashThinking });
    return { ok: true, data: { text: (out.content || "").trim(), ms: now() - t, model: usePro ? s.proModel : s.flashModel } };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export async function runTest(body, timeoutMs = 90000) {
  if (!NATIVE) return fetchJSON("/api/test", body, timeoutMs);
  const s = { ...getLocalSettings() };
  if (typeof body.apiKey === "string" && body.apiKey.trim()) s.apiKey = body.apiKey.trim();
  if (typeof body.baseUrl === "string" && body.baseUrl.trim()) s.baseUrl = body.baseUrl.trim().replace(/\/+$/, "");
  if (typeof body.noKey === "boolean") s.noKey = body.noKey;
  const tms = Number(body.timeoutMs);
  if (body.timeoutMs != null && body.timeoutMs !== "" && Number.isFinite(tms)) s.timeoutMs = Math.max(5000, Math.min(600000, tms));
  const flashModel = body.flashModel || s.flashModel, proModel = body.proModel || s.proModel;
  const flashThinking = body.flashThinking || s.flashThinking, proThinking = body.proThinking || s.proThinking;
  if (!s.apiKey && !s.noKey) return { ok: false, results: { flash: { ok: false, error: "没有 key：先粘贴 API Key，或勾选「本地部署模型」" } } };
  const results = {};
  const ping = async (name, model, thinking) => {
    const t = now();
    try {
      const out = await chat(s, model, [{ role: "user", content: "只回复两个字母：OK" }], { maxTokens: 30, temperature: 0, jsonMode: false, thinking });
      results[name] = { ok: true, ms: now() - t, reply: (out.content || "").trim().slice(0, 40) };
    } catch (e) {
      results[name] = { ok: false, error: String(e.message).slice(0, 400) };
    }
  };
  await ping("flash", flashModel, flashThinking);
  await ping("pro", proModel, proThinking);
  if (body.image && /^data:image\/jpeg;base64,/.test(body.image)) {
    const t = now();
    try {
      const out = await chat(s, flashModel, [{ role: "user", content: [
        { type: "image_url", image_url: { url: body.image } },
        { type: "text", text: "这张纯色图是什么颜色？只回答颜色名，两个字。" },
      ] }], { maxTokens: 30, temperature: 0, jsonMode: false, thinking: flashThinking });
      results.image = { ok: true, ms: now() - t, reply: (out.content || "").trim().slice(0, 40) };
    } catch (e) {
      results.image = { ok: false, error: String(e.message).slice(0, 400) };
    }
  }
  return { ok: results.flash?.ok === true, data: { results } };
}

// 原生模式保存照片到相册（PhotoSaver 插件，见 android/app/src/main/java）
export async function savePhotoNative(blob, filename) {
  const b64 = await new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(",")[1]);
    fr.onerror = rej;
    fr.readAsDataURL(blob);
  });
  return window.Capacitor.Plugins.PhotoSaver.saveImage({ base64: b64, filename });
}
