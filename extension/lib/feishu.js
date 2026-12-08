import { STATUS_TEXT } from "./status.js";
import { clip } from "./util.js";
const API = "https://open.feishu.cn/open-apis";
const TOKEN_INVALID = new Set([99991661, 99991663, 99991668, 99991671]);
class FeishuError extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const FIELD_DEFS = [
  { name: "昵称", type: 1 },
  { name: "主页链接", type: 15 },
  { name: "状态", type: 3 },
  { name: "岗位", type: 1 },
  { name: "匹配分", type: 2, property: { formatter: "0" } },
  { name: "画像", type: 1 },
  { name: "匹配理由", type: 1 },
  { name: "风险点", type: 1 },
  { name: "IP属地", type: 1 },
  { name: "小红书号", type: 1 },
  { name: "来源", type: 1 },
  { name: "来源帖子", type: 15 },
  { name: "打招呼时间", type: 5, property: { date_formatter: "yyyy/MM/dd HH:mm" } },
  { name: "最近消息时间", type: 5, property: { date_formatter: "yyyy/MM/dd HH:mm" } },
  { name: "AI已聊轮数", type: 2, property: { formatter: "0" } },
  { name: "最近一条消息", type: 1 },
  { name: "对话摘要", type: 1 },
  { name: "下一步", type: 1 },
  { name: "更新时间", type: 5, property: { date_formatter: "yyyy/MM/dd HH:mm" } },
  { name: "用户ID", type: 1 }
];
function profileUrl(c) {
  const tok = c.xsecToken ? `?xsec_token=${encodeURIComponent(c.xsecToken)}&xsec_source=pc_search` : "";
  return `https://www.xiaohongshu.com/user/profile/${c.userId}${tok}`;
}
function noteUrl(noteId, token) {
  return `https://www.xiaohongshu.com/explore/${noteId}` + (token ? `?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_search` : "");
}
function candidateFields(c, positionName = "") {
  const s = c.screen || {};
  const p = c.profile || {};
  const f = {
    昵称: c.nickname || c.userId,
    主页链接: { link: profileUrl(c), text: "打开主页" },
    状态: STATUS_TEXT[c.status] || c.status,
    岗位: positionName,
    画像: s.persona || "",
    匹配理由: (s.reasons || []).join("；") || (s.stage === "title" ? `标题初筛：${s.reason || ""}` : ""),
    风险点: (s.risks || []).join("；"),
    IP属地: p.ipLocation || "",
    小红书号: p.redId || "",
    来源: c.source ? `关键词「${c.source.keyword}」· ${clip(c.source.noteTitle, 40)}` : "",
    AI已聊轮数: c.aiRounds || 0,
    最近一条消息: clip(c.lastInboundText || "", 200),
    对话摘要: clip(c.summary || "", 500),
    下一步: clip(c.nextStep || "", 200),
    更新时间: c.updatedAt || Date.now(),
    用户ID: c.userId
  };
  if (typeof s.score === "number" && s.stage !== "title") f.匹配分 = s.score;
  if (c.source && c.source.noteId) f.来源帖子 = { link: noteUrl(c.source.noteId, c.source.noteToken), text: clip(c.source.noteTitle, 30) || "来源帖子" };
  if (c.greetedAt) f.打招呼时间 = c.greetedAt;
  const lastMsg = Math.max(c.lastInboundAt || 0, c.lastOutboundAt || 0);
  if (lastMsg) f.最近消息时间 = lastMsg;
  return f;
}
function createFeishu(cfg, { fetchImpl = globalThis.fetch } = {}) {
  let cached = null;
  async function token(force = false) {
    if (!cfg.appId || !cfg.appSecret) throw new FeishuError("还没有填写飞书 app_id / app_secret", "config");
    if (!force && cached && cached.expireAt - Date.now() > 5 * 60 * 1e3) return cached.token;
    let res;
    try {
      res = await fetchImpl(`${API}/auth/v3/tenant_access_token/internal`, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ app_id: cfg.appId, app_secret: cfg.appSecret })
      });
    } catch (e) {
      throw new FeishuError("连不上飞书：" + (e && e.message || e), "network");
    }
    const j = await res.json().catch(() => ({}));
    if (j.code !== 0 || !j.tenant_access_token) throw new FeishuError(`获取飞书 token 失败：${j.msg || res.status}（检查 app_id / app_secret）`, j.code, res.status);
    cached = { token: j.tenant_access_token, expireAt: Date.now() + (j.expire || 7200) * 1e3 };
    return cached.token;
  }
  async function api(method, path, { body, query, retried = false } = {}) {
    const qs = query ? "?" + new URLSearchParams(query).toString() : "";
    let res;
    try {
      res = await fetchImpl(`${API}${path}${qs}`, {
        method,
        headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json; charset=utf-8" },
        body: body ? JSON.stringify(body) : void 0
      });
    } catch (e) {
      if (e instanceof FeishuError) throw e;
      throw new FeishuError("连不上飞书：" + (e && e.message || e), "network");
    }
    const j = await res.json().catch(() => ({ code: -1, msg: `HTTP ${res.status}` }));
    if (TOKEN_INVALID.has(j.code) && !retried) {
      cached = null;
      return api(method, path, { body, query, retried: true });
    }
    if (j.code !== 0) throw new FeishuError(`飞书接口报错 ${j.code}：${j.msg || ""}`, j.code, res.status);
    return j.data || {};
  }
  const tbl = () => {
    if (!cfg.appToken || !cfg.tableId) throw new FeishuError("还没有填写多维表格链接（要包含 /base/… 和 ?table=…）", "config");
    return `/bitable/v1/apps/${cfg.appToken}/tables/${cfg.tableId}`;
  };
  async function listFields() {
    const out = [];
    let pageToken = "";
    for (let i = 0; i < 20; i++) {
      const d = await api("GET", `${tbl()}/fields`, { query: { page_size: 100, ...pageToken ? { page_token: pageToken } : {} } });
      out.push(...d.items || []);
      if (!d.has_more) break;
      pageToken = d.page_token;
    }
    return out;
  }
  async function ensureFields() {
    const fields = await listFields();
    const names = new Set(fields.map((f) => f.field_name));
    const created = [], renamed = [];
    if (!names.has("昵称")) {
      const primary = fields.find((f) => f.is_primary);
      if (primary && !FIELD_DEFS.some((d) => d.name === primary.field_name)) {
        await api("PUT", `${tbl()}/fields/${primary.field_id}`, { body: { field_name: "昵称", type: 1 } });
        renamed.push(`${primary.field_name} → 昵称`);
        names.add("昵称");
      }
    }
    for (const def of FIELD_DEFS) {
      if (names.has(def.name)) continue;
      const body = { field_name: def.name, type: def.type };
      if (def.property) body.property = def.property;
      if (def.name === "状态") body.property = { options: Object.values(STATUS_TEXT).map((name) => ({ name })) };
      await api("POST", `${tbl()}/fields`, { body });
      created.push(def.name);
    }
    return { created, renamed, total: FIELD_DEFS.length };
  }
  return {
    token,
    api,
    listFields,
    ensureFields,
    batchCreate: (records) => api("POST", `${tbl()}/records/batch_create`, { body: { records: records.map((fields) => ({ fields })) } }),
    batchUpdate: (records) => api("POST", `${tbl()}/records/batch_update`, { body: { records } }),
    sendMessage: (receiveIdType, receiveId, msgType, content) => api("POST", "/im/v1/messages", {
      query: { receive_id_type: receiveIdType },
      body: { receive_id: receiveId, msg_type: msgType, content: JSON.stringify(content) }
    })
  };
}
function card(title, markdown, buttons = [], template = "red") {
  const elements = [{ tag: "markdown", content: markdown }];
  const btns = buttons.filter((b) => b && b.url);
  if (btns.length) {
    elements.push({
      tag: "action",
      actions: btns.map((b) => ({ tag: "button", text: { tag: "plain_text", content: b.text }, url: b.url, type: b.primary ? "primary" : "default" }))
    });
  }
  return { config: { wide_screen_mode: true }, header: { template, title: { tag: "plain_text", content: title } }, elements };
}
export {
  FIELD_DEFS,
  FeishuError,
  candidateFields,
  card,
  createFeishu,
  noteUrl,
  profileUrl
};
