const STATUS_TEXT = {
  found: "待筛选",
  screened_reject: "不合适",
  maybe: "待定",
  qualified: "合适待打招呼",
  unavailable: "无法查看",
  greet_pending_review: "开场白待审核",
  greeted: "已打招呼",
  no_reply: "已打招呼未回复",
  chatting: "聊天中",
  interested: "有意向",
  not_interested: "无意向",
  needs_human: "需人工",
  do_not_contact: "不再联系",
  human_took_over: "人工已接手"
};
const STATUS_TONE = {
  found: "idle",
  screened_reject: "muted",
  maybe: "warn",
  qualified: "ok",
  unavailable: "muted",
  greet_pending_review: "warn",
  greeted: "run",
  no_reply: "muted",
  chatting: "run",
  interested: "ok",
  not_interested: "muted",
  needs_human: "danger",
  do_not_contact: "muted",
  human_took_over: "muted"
};
const PAUSE_TITLE = {
  user: "已手动暂停",
  login: "小红书登录失效",
  verify: "小红书要求验证",
  limit: "小红书提示操作太频繁",
  config: "设置不完整",
  ai: "AI 用不了了",
  error: "出错暂停"
};
const send = (msg) => chrome.runtime.sendMessage(msg).then((r) => {
  if (r && r.error) throw new Error(r.error);
  return r;
});
const fmtSecs = (s) => s >= 3600 ? `${Math.floor(s / 3600)} 小时 ${Math.floor(s % 3600 / 60)} 分` : s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`;
const STATUS_ORDER = [
  "needs_human",
  "interested",
  "chatting",
  "greeted",
  "no_reply",
  "qualified",
  "greet_pending_review",
  "maybe",
  "found",
  "screened_reject",
  "not_interested",
  "human_took_over",
  "do_not_contact",
  "unavailable"
];
function describe(st) {
  const r = st.runner;
  const secs = r.nextAt ? Math.max(0, Math.ceil((r.nextAt - Date.now()) / 1e3)) : 0;
  const info = r.phaseInfo || "";
  const out = (tone, title, detail = "") => ({ tone, title, detail, text: detail ? `${title}：${detail}` : title });
  if (r.paused) {
    if (["login", "verify", "limit"].includes(r.pauseKind)) {
      const why = String(r.pauseReason || "").trim();
      const end = why && !/[。！？.!?]$/.test(why) ? "。" : "";
      const next = r.pauseKind === "limit" ? "建议过几个小时或明天再继续。" : "处理好以后点「我处理好了，继续」。";
      return out("danger", PAUSE_TITLE[r.pauseKind], `${why}${end}${next}`);
    }
    if (r.pauseKind === "config") {
      if (st.configProblem) return out("warn", "还不能开始", st.configProblem);
      if (st.configProblem === "") return out("warn", "已暂停", "设置已经填好了，点「继续」接着干");
      return out("warn", "还不能开始", r.pauseReason || "设置不完整");
    }
    if (r.pauseKind === "ai") return out("danger", PAUSE_TITLE.ai, r.pauseReason || "请到设置页「AI 帮手」里检查");
    if (r.pauseKind === "error") return out("danger", "出错暂停", r.pauseReason || "");
    return out("warn", "已暂停", "点「继续」接着干");
  }
  if (!r.running) {
    if (st.configProblem) return out("idle", "没在运行", "设置还没填好，填好就能开始");
    if (st.aiOn === false) return out("idle", "没在运行", "点「开始」后，它会在后台按搜索词收集名单");
    if (st.novice) return out("warn", "新手保护模式", "点「开始」后只浏览、点赞、少量评论，不自动私信");
    if (st.mode && st.mode !== "auto") {
      const sw = st.switches || {};
      const extra = [sw.like && "点赞", sw.comment && "评论"].filter(Boolean);
      return out("idle", "没在运行", `点「开始」后，它会在后台找人、判断合不合适${extra.length ? `、${extra.join("、")}` : ""}，不发私信`);
    }
    return out("idle", "没在运行", "点「开始」后，它会在后台自动找人、打招呼、回复");
  }
  switch (r.phase) {
    case "search":
      return out("run", "正在工作", `搜索「${info}」`);
    case "note":
      return out("run", "正在工作", `看帖子：${info}`);
    case "profile":
      return out("run", "正在工作", `看主页：${info}`);
    case "ai":
      return out("run", "正在工作", `AI 在想：${info}`);
    case "like":
      return out("run", "正在工作", `给 ${info} 的帖子点赞`);
    case "comment":
      return out("run", "正在工作", `在 ${info} 的帖子下面评论`);
    case "notice":
      return out("run", "正在工作", "看通知：留过言的人有没有回复、点赞我们");
    case "greet":
      return out("run", "正在工作", `给 ${info} 打招呼`);
    case "inbox":
      return out("run", "正在工作", "看有没有人回复");
    case "chat":
      return out("run", "正在工作", `看 ${info}`);
    case "reply":
      return out("run", "正在工作", `回复 ${info}`);
    case "wait":
      return out("run", "正在工作", `${fmtSecs(secs)}后做下一步（故意放慢，防止被小红书限制）`);
    case "rest":
      return out("run", "休息一下", `${fmtSecs(secs)}后继续（防止被小红书限制）`);
    case "offhours": {
      const wh = st.workHours;
      return out("idle", "下班了", `${wh ? `工作时间 ${wh.start}–${wh.end}，` : ""}${fmtSecs(secs)}后自动开始`);
    }
    case "yield":
      return out("warn", "等你看完", "你正在看插件的小红书页面，切到别的标签页后它会继续");
    case "idle":
      return out("run", "待命中", (info || "暂时没有要做的事") + (secs && !info ? `，${fmtSecs(secs)}后再看` : ""));
    default:
      return out("run", "正在工作", "准备中…");
  }
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export {
  PAUSE_TITLE,
  STATUS_ORDER,
  STATUS_TEXT,
  STATUS_TONE,
  describe,
  esc,
  fmtSecs,
  fmtTime,
  send
};
