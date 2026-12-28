// Photo Coach 后端：静态服务 + 模型代理（OpenAI 兼容）。密钥只在服务端，浏览器拿不到。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { adviceMessages, inspireMessages, lookMessages, MOCK_ADVICE, MOCK_PLAN } from "./public/prompts.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const MOCK = process.env.MOCK === "1";

// config.json 每次请求重新读（1 秒缓存），改了 key 刷新页面就生效，不用重启
let cfgCache = { at: 0, cfg: {} };
function loadCfg() {
  const now = Date.now();
  if (now - cfgCache.at < 1000) return cfgCache.cfg;
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
  } catch (e) {
    console.warn("[config] 读取 config.json 失败，用默认值：", e.message);
  }
  cfgCache = { at: now, cfg };
  return cfg;
}
const C = () => {
  const cfg = loadCfg();
  return {
    apiKey: process.env.MODEL_API_KEY || cfg.apiKey || "",
    baseUrl: (cfg.baseUrl || "").replace(/\/+$/, ""),
    noKey: cfg.noKey === true, // 本地部署模型（llama.cpp / vLLM 等）不需要 key
    flash: cfg.flashModel || "",
    pro: cfg.proModel || "",
    flashThinking: cfg.flashThinking ?? "disabled", // 实时建议模型关思考更快；接口报错就改成 "enabled"
    proThinking: cfg.proThinking ?? "enabled",
    timeoutMs: Number(cfg.timeoutMs || 40000),
    allowImage: cfg.allowImage !== false, // 是否允许把取景截图发给模型"看一眼"
  };
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
  ".tflite": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === "/" || rel === "") rel = "/index.html";
  const file = path.normalize(path.join(PUB, rel));
  if (!file.startsWith(PUB)) return sendJSON(res, 403, { error: "forbidden" });
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return sendJSON(res, 404, { error: "not found: " + rel });
    const ext = path.extname(file).toLowerCase();
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": st.size,
    };
    headers["Cache-Control"] = rel.startsWith("/vendor/") ? "public, max-age=86400" : "no-cache";
    res.writeHead(200, headers);
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

function readBody(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) return reject(new Error("body too large"));
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (e) {
        reject(new Error("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

const maskKey = (k) => (k.length <= 8 ? "****" : k.slice(0, 4) + "…" + k.slice(-4));
const str2 = (v) => (typeof v === "string" ? v.trim() : "");

function extractJSON(s) {
  if (!s) return null;
  let t = String(s).trim();
  t = t.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

// 调模型（OpenAI 兼容接口）。可选参数被接口拒绝时自动降级重试。
async function chat(model, messages, { maxTokens = 400, temperature = 0.4, jsonMode = true, thinking } = {}, override = {}) {
  const { apiKey: API_KEY, baseUrl: BASE_URL, noKey: NO_KEY, timeoutMs: TIMEOUT_MS } = { ...C(), ...override };
  if (!API_KEY && !NO_KEY) throw Object.assign(new Error('未配置 API Key：请编辑 photo-coach/config.json 填入 apiKey（本地模型可设 "noKey": true）'), { status: 500 });
  if (!BASE_URL) throw Object.assign(new Error("未配置 baseUrl：请编辑 photo-coach/config.json 填入 OpenAI 兼容接口地址，如 http://192.168.1.10:8080/v1"), { status: 500 });
  const build = (opts) => {
    const body = { model: model || "default", messages, temperature, max_tokens: maxTokens, stream: false };
    if (opts.jsonMode) body.response_format = { type: "json_object" };
    if (opts.thinking) body.thinking = { type: opts.thinking };
    return body;
  };
  const attempt = async (body) => {
    const r = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await r.text();
    if (!r.ok) throw Object.assign(new Error(`模型接口 ${r.status}: ${text.slice(0, 400)}`), { status: r.status, body: text });
    const data = JSON.parse(text);
    const msg = data.choices?.[0]?.message;
    return { content: msg?.content ?? "", reasoning: msg?.reasoning_content || "", usage: data.usage };
  };
  let opts = { jsonMode, thinking };
  try {
    return await attempt(build(opts));
  } catch (e) {
    const b = String(e.body || "");
    const mention = /response_format|thinking|unknown|unsupported|invalid|not supported|参数/i.test(b);
    if (e.status === 400 && mention && (opts.jsonMode || opts.thinking)) {
      opts = { jsonMode: false, thinking: undefined };
      return await attempt(build(opts));
    }
    throw e;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const p = url.pathname;
  const t0 = Date.now();
  if (p !== "/api/ping") res.on("finish", () => console.log(`${req.method} ${p} ${res.statusCode} ${res.getHeader("Content-Length") || "-"}B ${Date.now() - t0}ms`));
  const { apiKey: API_KEY, baseUrl: BASE_URL, noKey: NO_KEY, flash: FLASH, pro: PRO, flashThinking: FLASH_THINKING, proThinking: PRO_THINKING, allowImage: ALLOW_IMAGE } = C();
  try {
    if (p === "/api/config" && req.method === "GET") {
      return sendJSON(res, 200, {
        hasKey: Boolean(API_KEY) || NO_KEY,
        mock: MOCK,
        flash: FLASH,
        pro: PRO,
        allowImage: ALLOW_IMAGE,
        baseUrl: BASE_URL,
      });
    }
    if (p === "/api/advice" && req.method === "POST") {
      const payload = await readBody(req);
      if (MOCK) return sendJSON(res, 200, MOCK_ADVICE);
      const t = Date.now();
      const out = await chat(FLASH, adviceMessages(payload), { maxTokens: 320, temperature: 0.4, thinking: FLASH_THINKING });
      const parsed = extractJSON(out.content);
      if (!parsed || typeof parsed.headline !== "string") {
        return sendJSON(res, 200, { headline: (out.content || "").trim().slice(0, 60) || "换个角度试试", tips: [], pose_id: null, pose_free: null, tone: "tip", _raw: true });
      }
      parsed.tips = Array.isArray(parsed.tips) ? parsed.tips.filter((x) => typeof x === "string").slice(0, 2) : [];
      parsed.ms = Date.now() - t;
      parsed.usage = out.usage;
      return sendJSON(res, 200, parsed);
    }
    if (p === "/api/inspire" && req.method === "POST") {
      const payload = await readBody(req);
      if (MOCK) return sendJSON(res, 200, MOCK_PLAN);
      const t = Date.now();
      const out = await chat(PRO, inspireMessages(payload), { maxTokens: 1200, temperature: 0.6, thinking: PRO_THINKING });
      const parsed = extractJSON(out.content);
      if (!parsed || !Array.isArray(parsed.poses)) {
        return sendJSON(res, 200, { title: "拍摄方案", raw: (out.content || "").trim(), _raw: true });
      }
      parsed.ms = Date.now() - t;
      return sendJSON(res, 200, parsed);
    }
    if (p === "/api/look" && req.method === "POST") {
      if (!ALLOW_IMAGE) return sendJSON(res, 400, { error: "config.json 里 allowImage 为 false" });
      const payload = await readBody(req);
      if (!payload.image || !/^data:image\/(jpeg|png|webp);base64,/.test(payload.image)) {
        return sendJSON(res, 400, { error: "image 必须是 jpeg/png/webp 的 dataURL" });
      }
      if (MOCK) return sendJSON(res, 200, { text: "（mock）人物略偏左，往右挪半步；地平线偏低可以，天空再少一点；逆光，开 HDR。", ms: 0 });
      const t = Date.now();
      const msgs = lookMessages(payload.prompt);
      msgs[1].content.unshift({ type: "image_url", image_url: { url: payload.image } });
      const model = payload.model === "pro" ? PRO : FLASH;
      const thinking = payload.model === "pro" ? PRO_THINKING : FLASH_THINKING;
      const out = await chat(model, msgs, { maxTokens: 500, temperature: 0.4, jsonMode: false, thinking });
      return sendJSON(res, 200, { text: (out.content || "").trim(), ms: Date.now() - t, model });
    }
    if (p === "/api/settings" && req.method === "GET") {
      const c = C();
      return sendJSON(res, 200, {
        hasKey: Boolean(c.apiKey) || c.noKey,
        keyMasked: c.apiKey ? maskKey(c.apiKey) : "",
        keyFromEnv: Boolean(process.env.MODEL_API_KEY) && !loadCfg().apiKey,
        noKey: c.noKey,
        baseUrl: c.baseUrl, flash: c.flash, pro: c.pro,
        flashThinking: c.flashThinking, proThinking: c.proThinking,
        allowImage: c.allowImage, timeoutMs: c.timeoutMs, mock: MOCK,
      });
    }
    if (p === "/api/settings" && req.method === "POST") {
      const body = await readBody(req);
      const next = { ...loadCfg() };
      const str = (v) => (typeof v === "string" ? v.trim() : undefined);
      if (typeof body.apiKey === "string") next.apiKey = body.apiKey.trim(); // 空字符串 = 清除
      const baseUrl = str(body.baseUrl);
      if (baseUrl) next.baseUrl = baseUrl.replace(/\/+$/, "");
      const flash = str(body.flashModel), pro = str(body.proModel);
      if (flash) next.flashModel = flash;
      if (pro) next.proModel = pro;
      if (body.flashThinking === "enabled" || body.flashThinking === "disabled") next.flashThinking = body.flashThinking;
      if (body.proThinking === "enabled" || body.proThinking === "disabled") next.proThinking = body.proThinking;
      if (typeof body.allowImage === "boolean") next.allowImage = body.allowImage;
      if (typeof body.noKey === "boolean") next.noKey = body.noKey;
      if (Number.isFinite(Number(body.timeoutMs))) next.timeoutMs = Math.max(5000, Math.min(600000, Number(body.timeoutMs)));
      fs.writeFileSync(path.join(__dirname, "config.json"), JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
      cfgCache.at = 0;
      console.log("[settings] 已保存 config.json  key=" + (next.apiKey ? maskKey(next.apiKey) : "空"));
      return sendJSON(res, 200, { ok: true, hasKey: Boolean(next.apiKey), keyMasked: next.apiKey ? maskKey(next.apiKey) : "" });
    }
    if (p === "/api/test" && req.method === "POST") {
      // 用表单里的值临时测试，不保存
      const body = await readBody(req);
      const cur = C();
      const override = {
        apiKey: typeof body.apiKey === "string" && body.apiKey.trim() ? body.apiKey.trim() : cur.apiKey,
        baseUrl: (str2(body.baseUrl) || cur.baseUrl).replace(/\/+$/, ""),
      };
      const flashModel = str2(body.flashModel) || cur.flash, proModel = str2(body.proModel) || cur.pro;
      const flashThinking = body.flashThinking || cur.flashThinking, proThinking = body.proThinking || cur.proThinking;
      if (!override.apiKey) return sendJSON(res, 200, { ok: false, results: { flash: { ok: false, error: "没有 key：先粘贴 API Key" } } });
      const results = {};
      const ping = async (name, model, thinking) => {
        const t = Date.now();
        try {
          const out = await chat(model, [{ role: "user", content: "只回复两个字母：OK" }], { maxTokens: 30, temperature: 0, jsonMode: false, thinking }, override);
          results[name] = { ok: true, ms: Date.now() - t, reply: (out.content || "").trim().slice(0, 40) };
        } catch (e) {
          results[name] = { ok: false, error: String(e.message).slice(0, 400) };
        }
      };
      await ping("flash", flashModel, flashThinking);
      await ping("pro", proModel, proThinking);
      if (body.image && /^data:image\/jpeg;base64,/.test(body.image)) {
        const t = Date.now();
        try {
          const out = await chat(flashModel, [{ role: "user", content: [
            { type: "image_url", image_url: { url: body.image } },
            { type: "text", text: "这张纯色图是什么颜色？只回答颜色名，两个字。" },
          ] }], { maxTokens: 30, temperature: 0, jsonMode: false, thinking: flashThinking }, override);
          results.image = { ok: true, ms: Date.now() - t, reply: (out.content || "").trim().slice(0, 40) };
        } catch (e) {
          results.image = { ok: false, error: String(e.message).slice(0, 400) };
        }
      }
      return sendJSON(res, 200, { ok: results.flash?.ok === true, results });
    }
    if (p === "/api/ping" && req.method === "GET") return sendJSON(res, 200, { ok: true, mock: MOCK, hasKey: Boolean(API_KEY) || NO_KEY });
    if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res, p);
    sendJSON(res, 405, { error: "method not allowed" });
  } catch (e) {
    console.error(`[api] ${p} ->`, e.status || "", e.message);
    sendJSON(res, e.status && e.status >= 500 ? 502 : 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  const { baseUrl, flash, pro, apiKey, noKey } = C();
  console.log(`Photo Coach → http://${HOST}:${PORT}`);
  console.log(`  模型: ${flash || "（接口默认）"} (实时建议) / ${pro || "（接口默认）"} (灵感)  base=${baseUrl || "（未配置）"}`);
  console.log(`  key: ${apiKey ? "已配置" : noKey ? "本地模型，不需要" : "未配置 → 编辑 config.json 填 apiKey，或设置环境变量 MODEL_API_KEY"}   mock: ${MOCK ? "on" : "off"}`);
});
