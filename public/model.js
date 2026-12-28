// 原生模式下（Capacitor）在 App 内直连模型接口（OpenAI 兼容）：走 CapacitorHttp 的原生网络栈，不受浏览器 CORS 限制。
// 可选参数（response_format / thinking）被接口拒绝时自动降级重试，和 server.js 的逻辑一致。
export async function chat(settings, model, messages, { maxTokens = 400, temperature = 0.4, jsonMode = true, thinking } = {}) {
  if (!settings.apiKey && !settings.noKey) throw new Error("没有 API Key：点 ⚙️ 填一个，或勾选「本地部署模型」");
  if (!settings.baseUrl) throw new Error("没填 Base URL：点 ⚙️ 填模型接口地址，如 http://192.168.1.10:8080/v1");
  const build = (o) => {
    const body = { model: model || "default", messages, temperature, max_tokens: maxTokens, stream: false };
    if (o.jsonMode) body.response_format = { type: "json_object" };
    if (o.thinking) body.thinking = { type: o.thinking };
    return body;
  };
  const attempt = async (body) => {
    const sec = Math.round((settings.timeoutMs || 40000) / 1000);
    const post = () => window.Capacitor.Plugins.CapacitorHttp.post({
      url: settings.baseUrl.replace(/\/+$/, "") + "/chat/completions",
      headers: { "Content-Type": "application/json", ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}) },
      data: JSON.stringify(body),
      connectTimeout: 15000,
      readTimeout: settings.timeoutMs || 40000,
    });
    let r;
    try {
      r = await post();
    } catch (e) {
      // 原生层超时 / 断连时不带 HTTP 状态，换成能看懂的话
      const m = String(e?.message || e);
      if (/timeout|timed out|超时/i.test(m)) throw new Error(`请求超时（${sec} 秒）：模型太慢，去 ⚙️ 把「超时时间」调大`);
      if (/connect|ECONN|unreachable|refused|ENOTFOUND/i.test(m)) throw new Error("连不上模型服务：检查 Base URL、端口，以及电脑防火墙");
      throw e;
    }
    if (r.status < 200 || r.status >= 300) {
      const text = typeof r.data === "string" ? r.data : JSON.stringify(r.data || {});
      throw Object.assign(new Error(`模型接口 ${r.status}: ${text.slice(0, 400)}`), { status: r.status });
    }
    const data = typeof r.data === "string" ? JSON.parse(r.data) : r.data;
    const msg = data?.choices?.[0]?.message;
    // Qwen 等推理模型会把 <think>…</think> 混在 content 里（llama.cpp 不单独给 reasoning_content），去掉
    let content = msg?.content == null ? "" : String(msg.content);
    if (content.includes("<think>")) {
      const end = content.lastIndexOf("</think>");
      content = end >= 0 ? content.slice(end + "</think>".length) : "";
    }
    return { content: content.trim(), usage: data?.usage };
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
