class AiError extends Error {
  constructor(message, kind, status) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}
function endpointOf(baseUrl) {
  const u = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!u) return "";
  return /\/chat\/completions$/.test(u) ? u : u + "/chat/completions";
}
function extractJSON(text) {
  let t = String(text ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch {
  }
  const start = t.indexOf("{");
  if (start < 0) throw new AiError("AI 没有输出 JSON", "parse");
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        return JSON.parse(t.slice(start, i + 1));
      } catch {
        break;
      }
    }
  }
  throw new AiError("AI 输出的 JSON 解析失败：" + t.slice(0, 120), "parse");
}
function parseSSE(buffer) {
  const lines = buffer.split(/\r?\n/);
  const rest = lines.pop();
  const parts = [];
  let finished = false;
  for (const line of lines) {
    const m = line.match(/^data:\s?(.*)$/);
    if (!m) continue;
    const data = m[1].trim();
    if (!data) continue;
    if (data === "[DONE]") {
      finished = true;
      continue;
    }
    try {
      const j = JSON.parse(data);
      const d = j.choices && j.choices[0] && (j.choices[0].delta || j.choices[0].message);
      if (d && typeof d.content === "string") parts.push(d.content);
      if (j.error) throw new AiError("AI 接口报错：" + (j.error.message || JSON.stringify(j.error)), "server");
    } catch (e) {
      if (e instanceof AiError) throw e;
    }
  }
  return [rest, parts, finished];
}
function httpError(status, body) {
  const msg = String(body || "").slice(0, 300);
  if (status === 401 || status === 403) return new AiError(`AI 接口拒绝访问（${status}），请检查 key：${msg}`, "auth", status);
  if (status === 402 || /insufficient[_ ]balance/i.test(msg)) return new AiError(`AI 账户余额不足（${status}），请到 AI 服务商的网站充值后再点「继续」：${msg}`, "balance", status);
  if (status === 404) return new AiError(`AI 接口地址或模型名不对（404）：${msg}`, "notfound", status);
  if (status === 429) return new AiError(`AI 接口限流或余额不足（429）：${msg}`, "rate", status);
  if (status === 400) return new AiError(`AI 接口不接受这个请求（400）：${msg}`, "bad_request", status);
  return new AiError(`AI 接口出错（${status}）：${msg}`, "server", status);
}
function thinkingParam(cfg, thinking = false) {
  const host = (() => {
    try {
      return new URL(String(cfg && cfg.baseUrl || "")).hostname;
    } catch {
      return "";
    }
  })();
  if (host !== "api.deepseek.com") return null;
  if (/^deepseek-(chat|reasoner)$/i.test(String(cfg && cfg.model || ""))) return null;
  return { type: thinking ? "enabled" : "disabled" };
}
const hasImages = (messages) => (messages || []).some((m) => Array.isArray(m && m.content) && m.content.some((p) => p && p.type === "image_url"));
function stripImages(messages) {
  return (messages || []).map((m) => Array.isArray(m && m.content) ? { ...m, content: m.content.filter((p) => p && p.type === "text").map((p) => p.text).join("\n") } : m);
}
async function chat(cfg, messages, opts = {}) {
  const { timeoutMs = 18e4, keepAlive, temperature = 0.3, json = false, thinking = false, fetchImpl = globalThis.fetch } = opts;
  const url = endpointOf(cfg && cfg.baseUrl);
  if (!url || !cfg.model) throw new AiError("还没有配置 AI 接口（地址和模型）", "config");
  const body = { model: cfg.model, messages, temperature, stream: true };
  if (json && cfg.jsonMode !== false) body.response_format = { type: "json_object" };
  const think = thinkingParam(cfg, thinking);
  if (think) body.thinking = think;
  const headers = { "content-type": "application/json", accept: "text/event-stream, application/json" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const ka = keepAlive ? setInterval(() => {
    try {
      keepAlive();
    } catch {
    }
  }, 2e4) : null;
  try {
    let res;
    try {
      res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal: ctrl.signal });
    } catch (e) {
      if (ctrl.signal.aborted) throw new AiError(`AI 接口超过 ${Math.round(timeoutMs / 1e3)} 秒没有响应`, "timeout");
      throw new AiError("连不上 AI 接口：" + (e && e.message || e), "network");
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (res.status === 400 && body.response_format && /response_format|json_object|json mode/i.test(text)) {
        return chat({ ...cfg, jsonMode: false }, messages, opts);
      }
      if ((res.status === 400 || res.status === 422) && hasImages(messages)) {
        return chat(cfg, stripImages(messages), opts);
      }
      throw httpError(res.status, text);
    }
    const ctype = res.headers.get("content-type") || "";
    if (!res.body || /application\/json/.test(ctype)) {
      const j = await res.json();
      const m = j.choices && j.choices[0] && j.choices[0].message;
      return { text: m && m.content || "", usage: j.usage || null };
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "", out = "";
    for (; ; ) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (e) {
        if (ctrl.signal.aborted) throw new AiError(`AI 接口超过 ${Math.round(timeoutMs / 1e3)} 秒没有输出完`, "timeout");
        throw new AiError("读取 AI 输出时断开：" + (e && e.message || e), "network");
      }
      if (chunk.done) break;
      buf += dec.decode(chunk.value, { stream: true });
      const [rest, parts, finished] = parseSSE(buf);
      buf = rest;
      out += parts.join("");
      if (finished) break;
    }
    if (buf.trim()) out += parseSSE(buf + "\n")[1].join("");
    return { text: out, usage: null };
  } finally {
    clearTimeout(timer);
    if (ka) clearInterval(ka);
  }
}
async function chatJSON(cfg, messages, opts = {}) {
  const first = await chat(cfg, messages, { ...opts, json: true });
  try {
    return extractJSON(first.text);
  } catch (e) {
    if (!(e instanceof AiError) || e.kind !== "parse") throw e;
    const retry = await chat(cfg, [
      ...messages,
      { role: "assistant", content: first.text.slice(0, 4e3) },
      { role: "user", content: "上面的输出不是合法的 JSON。请只输出一个 JSON 对象，不要任何其他文字。" }
    ], { ...opts, json: true });
    return extractJSON(retry.text);
  }
}
export {
  AiError,
  chat,
  chatJSON,
  endpointOf,
  extractJSON,
  parseSSE,
  stripImages,
  thinkingParam
};
