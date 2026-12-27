// 原生模式下（Capacitor）在 App 内直连 GLM：走 CapacitorHttp 的原生网络栈，不受浏览器 CORS 限制。
// 可选参数（response_format / thinking）被接口拒绝时自动降级重试，和 server.js 的逻辑一致。
export async function chat(settings, model, messages, { maxTokens = 400, temperature = 0.4, jsonMode = true, thinking } = {}) {
  if (!settings.apiKey) throw new Error("没有 API Key：点 ⚙️ 填一个");
  const build = (o) => {
    const body = { model, messages, temperature, max_tokens: maxTokens, stream: false };
    if (o.jsonMode) body.response_format = { type: "json_object" };
    if (o.thinking) body.thinking = { type: o.thinking };
    return body;
  };
  const attempt = async (body) => {
    const r = await window.Capacitor.Plugins.CapacitorHttp.post({
      url: settings.baseUrl.replace(/\/+$/, "") + "/chat/completions",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.apiKey}` },
      data: JSON.stringify(body),
      connectTimeout: 15000,
      readTimeout: settings.timeoutMs || 40000,
    });
    if (r.status < 200 || r.status >= 300) {
      const text = typeof r.data === "string" ? r.data : JSON.stringify(r.data || {});
      throw Object.assign(new Error(`GLM ${r.status}: ${text.slice(0, 400)}`), { status: r.status });
    }
    const data = typeof r.data === "string" ? JSON.parse(r.data) : r.data;
    const msg = data?.choices?.[0]?.message;
    return { content: msg?.content ?? "", usage: data?.usage };
  };
  let o = { jsonMode, thinking };
  try {
    return await attempt(build(o));
  } catch (e) {
    const mention = /response_format|thinking|unknown|unsupported|invalid|not supported|参数/i.test(String(e.message));
    if (e.status === 400 && mention && (o.jsonMode || o.thinking)) {
      o = { jsonMode: false, thinking: undefined };
      return attempt(build(o));
    }
    throw e;
  }
}

export function extractJSON(s) {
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
