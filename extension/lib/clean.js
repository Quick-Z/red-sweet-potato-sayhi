const CLEAN_ITEMS = [
  { key: "like", name: "点赞数据", desc: "给谁点过赞、对方的回应（今天已经用掉的点赞次数不跟着清）" },
  { key: "chat", name: "私信数据", desc: "所有私信内容；打过招呼、在聊的人标为「人工已接手」，AI 不再自动回" },
  { key: "comment", name: "评论数据", desc: "留过的言、回复、对方的互动；清完可能给同一篇帖子再留言（今天已经用掉的次数不跟着清）" },
  { key: "browse", name: "主页和帖子数据", desc: "看过的主页摘要、读过的帖子正文、样例主页" },
  { key: "candidates", name: "候选人名单", desc: "所有候选人和私信；搜索记录也清掉，之后会重新搜" },
  { key: "logs", name: "运行记录", desc: "控制台「运行记录」里的操作明细" },
  { key: "counters", name: "今日计数", desc: "今天各操作已经用掉的次数，清零后按 0 重新算" }
];
const CLEAN_KEYS = CLEAN_ITEMS.map((x) => x.key);
const CHAT_STATUSES = ["greeted", "no_reply", "chatting", "interested", "needs_human"];
const chatted = (c) => !!(c && (c.greetedAt || CHAT_STATUSES.includes(c.status)));
const AUTO_CHAT_STATUSES = ["greeted", "no_reply", "chatting"];
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const CHAT_FIELDS = ["replyDueAt", "needsCheck", "inboxPreview", "aiRounds", "lastInboundAt", "draft", "greetRetryAt", "summary", "nextStep"];
function stopChat(c) {
  const next = { ...c };
  for (const k of CHAT_FIELDS) delete next[k];
  if (AUTO_CHAT_STATUSES.includes(c.status)) {
    next.status = "human_took_over";
    next.handledAt = Date.now();
    next.handoffReason = "私信数据已清理";
  }
  return next;
}
const FIELD_KEYS = {
  like: ["like", "likeResponses"],
  comment: ["comment", "interactions", "warm"],
  browse: ["profile", "sourceNote"]
};
const needClean = (c, scope) => {
  if (scope === "chat") {
    return CHAT_FIELDS.some((k) => has(c, k)) || AUTO_CHAT_STATUSES.includes(c.status);
  }
  return (FIELD_KEYS[scope] || []).some((k) => has(c, k));
};
function cleanCandidates(list, scope) {
  const out = [];
  for (const c of list) {
    if (!needClean(c, scope)) continue;
    let next;
    if (scope === "chat") {
      next = stopChat(c);
    } else {
      next = { ...c };
      for (const k of FIELD_KEYS[scope]) delete next[k];
    }
    out.push({ ...next, updatedAt: Date.now() });
  }
  return out;
}
export {
  CHAT_STATUSES,
  CLEAN_ITEMS,
  CLEAN_KEYS,
  chatted,
  cleanCandidates,
  stopChat
};
