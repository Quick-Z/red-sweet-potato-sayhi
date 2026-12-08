import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { today } from "../extension/lib/util.js";
const realNow = Date.now;
const clock = { real: realNow(), fake: realNow(), speed: 60 };
Date.now = () => clock.fake + (realNow() - clock.real) * clock.speed;
const store = {};
const ME = "me0000000000000000000000";
const sim = { visits: [], chats: {}, notes: {}, likes: {}, commentPages: {}, posts: {}, posted: [], notices: {} };
const chatKey = (url) => new URL(url).searchParams.get("openUid") || "";
function fakeExec(tab, name, args) {
  const url = new URL(tab.url);
  switch (name) {
    case "pageProbe":
      return { url: tab.url, hasState: true, loggedIn: true, me: { userId: ME, nickname: "测试账号" } };
    case "pageDetectBlock":
      return null;
    case "pageSearchState":
      return { ready: true, keyword: url.searchParams.get("keyword"), count: 0, sortedNewest: true };
    case "pageSearchSortNewest":
      return { ok: true };
    case "pageSearchScroll":
      return { count: 0, loaded: 0 };
    case "pageReadSearchNotes":
      sim.visits.push("search:" + url.searchParams.get("keyword"));
      return [];
    case "pageReadNote": {
      sim.visits.push("note:" + args[0]);
      if (sim.onReadNote) sim.onReadNote(args[0]);
      if (sim.notes[args[0]] && sim.notes[args[0]].gone) return { ok: false, gone: true, reason: "当前笔记暂时无法浏览" };
      return { ok: true, note: { noteId: args[0], title: "t", desc: "正文", tags: [], userId: "" } };
    }
    case "pageReadProfile":
      sim.visits.push("profile:" + args[0]);
      return { ok: false, gone: true, reason: "用户不存在" };
    case "pageReadChatList":
      sim.visits.push("inbox");
      return { ok: true, items: [] };
    case "pageReadChat": {
      const uid = args[0] || chatKey(tab.url);
      sim.visits.push("chat:" + uid);
      return { ok: true, ready: true, userId: uid, messages: sim.chats[uid] || [], hint: "", canSend: true };
    }
    case "pageSendChat": {
      const uid = chatKey(tab.url);
      sim.visits.push("send:" + uid);
      (sim.chats[uid] = sim.chats[uid] || []).push({ remoteId: `${uid}.out${sim.visits.length}`, direction: "out", text: args[0] });
      return { ok: true, sent: true };
    }
    case "pageLikeNote":
      sim.visits.push("like:" + args[0]);
      return sim.likes[args[0]] || { ok: true, clicked: true };
    case "pageReadNoteComments": {
      sim.visits.push("cread:" + args[0]);
      if (sim.onReadNote) sim.onReadNote(args[0]);
      const p = sim.commentPages[args[0]] || {};
      return { ok: true, me: ME, loaded: true, mine: false, comments: [], ...p, note: { noteId: args[0], title: "小户型改造", desc: "奶油色墙面配原木柜子", tags: ["装修"], userId: "author", nickname: "作者", time: Date.now(), commentCount: "0", ...p.note || {} } };
    }
    case "pageReadNotices":
      sim.visits.push("notice:" + args[0]);
      return { ok: true, key: args[0], items: sim.notices[args[0]] || [] };
    case "pageOpenNoticeTab":
      return { ok: true };
    case "pagePostComment": {
      sim.visits.push("cpost:" + args[0]);
      sim.posted.push({ noteId: args[0], text: args[1], target: args[2] });
      return sim.posts[args[0]] || { ok: true, clicked: true, commentId: "c-" + args[0] };
    }
    default:
      throw new Error("unexpected injected function " + name);
  }
}
const ai = { calls: [], hooks: {} };
const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
const COMMENT_TEXTS = ["奶油色墙面配原木柜子好温柔，墙面是什么漆呀", "收纳柜做到顶的思路好实用，层板间距怎么定的", "这个小飘窗改成书桌太会利用空间了吧", "厨房的转角拉篮看起来很顺手，是定制的吗"];
const DEFAULT_OUT = {
  warm: () => ({ dm: true, reason: "回复很友好，也符合要求" }),
  comment: () => ({ action: "comment", target: null, text: COMMENT_TEXTS[ai.calls.filter((c) => c.kind === "comment").length % COMMENT_TEXTS.length], reason: "" }),
  opener: () => ({ message: "你好" }),
  reply: () => ({ message: "在的", intent: "undecided", handoff: false, summary: "", nextStep: "" }),
  plan: () => ({ keywords: ["计划词"] }),
  prescreen: () => ({ items: [] }),
  screen: () => ({ fit: "no", score: 10, reasons: ["不相关"], risks: [], persona: "不相关的人" })
};
globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  if (u.host === "ai.test") {
    const body = JSON.parse(init.body);
    const prompt = body.messages.map((m) => m.content).join("\n");
    const nick = (prompt.match(/昵称：(.*)/) || [])[1] || "";
    const kind = /主动给他发一条私信合不合适/.test(prompt) ? "warm" : /留一条评论/.test(prompt) ? "comment" : /第一条私信/.test(prompt) ? "opener" : /替用户回复/.test(prompt) ? "reply" : /生成 3/.test(prompt) ? "plan" : /挑出值得/.test(prompt) ? "prescreen" : "screen";
    const key = nick ? `${kind}:${nick}` : kind;
    ai.calls.push({ key, kind, nick, prompt });
    const hook = ai.hooks[key] || ai.hooks[kind];
    const out = hook ? await hook({ prompt, nick }) : DEFAULT_OUT[kind]();
    return json({ choices: [{ message: { content: JSON.stringify(out) } }] });
  }
  if (u.host === "open.feishu.cn") {
    const path = u.pathname.replace("/open-apis", "");
    if (path.endsWith("/tenant_access_token/internal")) return json({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (path === "/im/v1/messages") return json({ code: 0, data: {} });
  }
  throw new Error("unexpected fetch " + url);
};
let onMessage = null;
const tabs = new Map();
let nextTabId = 100;
globalThis.chrome = {
  storage: {
    local: {
      get: async (k) => typeof k === "string" ? k in store ? { [k]: structuredClone(store[k]) } : {} : structuredClone(store),
      set: async (o) => {
        Object.assign(store, structuredClone(o));
      }
    }
  },
  alarms: { create() {
  }, onAlarm: { addListener() {
  } } },
  tabs: {
    get: async (id) => {
      if (!tabs.has(id)) throw new Error("No tab with id: " + id);
      return { ...tabs.get(id) };
    },
    update: async (id, props) => {
      const t = tabs.get(id);
      if (!t) throw new Error("No tab with id: " + id);
      if (props.url) t.url = props.url;
      return { ...t };
    },
    remove: async (id) => {
      tabs.delete(id);
    },
    query: async () => [],
    create: async ({ url }) => {
      const t = { id: nextTabId++, url, status: "complete", windowId: 1 };
      tabs.set(t.id, t);
      return { ...t };
    },
    onRemoved: { addListener() {
    } }
  },
  windows: {
    create: async ({ url }) => {
      const t = { id: nextTabId++, url, status: "complete", windowId: 1 };
      tabs.set(t.id, t);
      return { id: 1, tabs: [{ ...t }] };
    },
    get: async (id) => ({ id, focused: false, state: "minimized" }),
    update: async () => ({}),
    remove: async () => {
    },
    getLastFocused: async () => ({ id: 1 })
  },
  scripting: {
    executeScript: async ({ target, func, args }) => [{ result: fakeExec(tabs.get(target.tabId), func.name, args || []) }]
  },
  runtime: {
    id: "x",
    onMessage: { addListener(fn) {
      onMessage = fn;
    } },
    onStartup: { addListener() {
    } },
    onInstalled: { addListener() {
    } },
    getURL: (p) => "chrome-extension://x/" + p,
    getPlatformInfo: async () => ({})
  },
  notifications: { create: async () => {
  }, onClicked: { addListener() {
  } } },
  downloads: {
    download: async () => 1,
    search: async () => [],
    erase: async () => [],
    removeFile: async () => {
    },
    show: () => {
    },
    setUiOptions: async () => {
    },
    onDeterminingFilename: { addListener() {
    } }
  },
  action: { setBadgeText: async () => {
  }, setBadgeBackgroundColor: async () => {
  }, setTitle: async () => {
  } }
};
const send = (msg) => new Promise((resolve) => onMessage(msg, {}, resolve));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, ms, what) {
  const end = realNow() + ms;
  while (realNow() < end) {
    if (await pred()) return;
    await sleep(50);
  }
  const st = await send({ type: "status" });
  const { items } = await send({ type: "listCandidates" });
  const log = await send({ type: "log" });
  console.log("runner", JSON.stringify(st.runner));
  console.log("candidates", JSON.stringify(items.map((c) => [c.userId, c.status, c.promptSnap])));
  console.log("visits", JSON.stringify(sim.visits));
  console.log("ai", JSON.stringify(ai.calls.slice(-20).map((c) => c.key)));
  console.log("log", JSON.stringify(log.items.slice(0, 10).map((a) => [a.type, a.target, a.result, a.detail])));
  throw new Error("等待超时：" + what);
}
await import("../extension/background.js");
const { db } = await import("../extension/lib/db.js");
const status = () => send({ type: "status" });
const getC = async (userId) => (await send({ type: "getCandidate", userId })).candidate;
const logs = async () => (await send({ type: "log", limit: 1e3 })).items;
const aiCalls = (kind) => ai.calls.filter((c) => c.kind === kind);
const patchC = (userId, patch) => db.update("candidates", userId, (c) => ({ ...c, ...patch }));
const logCount = async (type, target, result) => (await logs()).filter((a) => a.type === type && a.target === target && (!result || a.result === result)).length;
const T = Date.now() - 36e5;
const profileOf = (nickname, desc) => ({
  nickname,
  desc,
  ipLocation: "广东",
  fans: 120,
  follows: 30,
  interaction: 800,
  posted: 3,
  notes: [{ noteId: "pn" + nickname, title: desc + "的日常" }],
  readAt: T
});
const sourceOf = (nickname, title) => ({ keyword: "设计", noteId: "src" + nickname, noteToken: "tk", noteTitle: title, noteType: "normal", timeText: "1天前" });
const screenOf = (fit, score, reason) => ({ stage: "profile", fit, score, reasons: [reason], risks: [], persona: reason, model: "m", at: T });
async function seed(userId, nickname, positionId, status2, extra = {}) {
  await db.put("candidates", {
    userId,
    nickname,
    positionId,
    status: status2,
    xsecToken: "tok",
    source: sourceOf(nickname, nickname + "的帖子"),
    createdAt: T,
    updatedAt: T,
    statusAt: T,
    ...extra
  });
}
const seedJudged = (userId, nickname, positionId, status2, screen, extra = {}) => seed(userId, nickname, positionId, status2, {
  profile: profileOf(nickname, nickname + "的简介"),
  sourceNote: { title: nickname + "的帖子", desc: "正文" },
  screen,
  ...extra
});
const ALL_DAY = { start: "00:00", end: "00:00", browseOutside: true };
function settingsFor(posId, { mode = "auto", comment = { enabled: true }, limits = {} } = {}) {
  return {
    mode,
    like: { enabled: false },
    comment,
    ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" } },
    feishu: {},
    local: { enabled: false },
    limits: { profilePerDay: 500, greetPerDay: 200, searchPerDay: 0, notePerDay: 500, likePerDay: 20, commentPerDay: 3, ...limits },
    search: { minPool: 5, prescreen: false, readSourceNote: false, researchHours: 12, maxBacklog: 100, minScore: 60 },
    pace: { restEvery: 0, opDelayMin: 600, opDelayMax: 600 },
    replyDelay: { min: 600, max: 600 },
    maxAiRounds: 10,
    inboxCheck: { start: "00:00", end: "00:00", min: 120, max: 120 },
    workHours: ALL_DAY,
    positions: [{ id: posId, prompt: "找设计师，打个招呼就好", keywords: ["kw"], enabled: true, target: 0 }]
  };
}
async function save(settings) {
  const r = await send({ type: "saveSettings", settings });
  assert.equal(r.error, void 0, r.error);
  return r;
}
function ensureWorker() {
  const r = store.runner || {};
  if (r.workerTabId != null && tabs.has(r.workerTabId)) return;
  const t = { id: nextTabId++, url: "https://www.xiaohongshu.com/explore", status: "complete", windowId: 1 };
  tabs.set(t.id, t);
  store.runner = { ...r, workerTabId: t.id, workerWindowId: 1, workerMode: "window" };
}
async function stopRun() {
  await send({ type: "stop" });
  await waitFor(async () => !(await status()).runner.pumping, 2e4, "主循环停下");
}
async function runOnce(what, pred = async () => true, { keepGap = false, notice: notice2 = false } = {}) {
  ensureWorker();
  store.runner = {
    ...store.runner || {},
    lastInboxAt: Date.now(),
    lastNoticeAt: notice2 ? 0 : Date.now(),
    nextPageAt: 0,
    nextAt: 0,
    ...keepGap ? {} : { commentNextAt: 0 }
  };
  sim.visits = [];
  await send({ type: "start" });
  try {
    await waitFor(async () => !(await status()).runner.pumping && await pred(), 3e4, what);
  } finally {
    await stopRun();
  }
}
const resetToday = () => db.update("counters", today(), (c) => ({ ...c || { day: today() }, comment: 0, commentLook: 0, commentFailStreak: 0 }));
const counters = async () => (await status()).counters || {};
const DAY = 864e5;
const judged = (uid, nick, pos, extra = {}) => seedJudged(uid, nick, pos, "maybe", screenOf("maybe", 60, "不确定"), {
  sourceNote: { title: nick + "的帖子", desc: nick + "的帖子正文：小户型改造", time: Date.now() - 2 * DAY },
  ...extra
});
test("[评论 1] 有空时评论待定的人的来源帖子：读帖子 → AI 写 → 只发一次；记下来不再评；下一条要隔一两个小时", async () => {
  const P = "cm1", U = "cm1A";
  await resetToday();
  await judged(U, "小评", P);
  await judged("cm1B", "小二", P);
  await save(settingsFor(P));
  await runOnce("评论小评的帖子", async () => await logCount("comment", "小评", "ok") + await logCount("comment", "小二", "ok") > 0);
  const first = (await getC(U)).comment ? U : "cm1B";
  const c = await getC(first);
  assert.deepEqual(sim.visits, ["cread:" + c.source.noteId, "cpost:" + c.source.noteId], "打开帖子、发了一次");
  assert.equal(c.comment.state, "sent");
  assert.ok(COMMENT_TEXTS.includes(c.comment.text));
  assert.equal(c.comment.kind, "note");
  assert.equal(c.comment.commentId, "c-" + c.source.noteId);
  assert.equal(c.status, "maybe", "状态不变");
  const cnt = await counters();
  assert.equal(cnt.comment, 1);
  assert.equal(cnt.commentLook, 1);
  assert.ok((await status()).runner.commentNextAt > Date.now() + 50 * 6e4, "下一条至少隔 60 分钟");
  const { items } = await send({ type: "listEngagements" });
  const rec = items.find((x) => x.userId === first && x.type === "comment");
  assert.equal(rec.text, c.comment.text, "控制台「点赞和留言」能看到");
  assert.equal(rec.state, "sent");
  assert.equal(rec.noteId, c.source.noteId);
  await runOnce("间隔没到：不评第二个人", void 0, { keepGap: true });
  assert.deepEqual(sim.visits, []);
  await runOnce("间隔到了：评第二个人", async () => (await counters()).comment === 2);
  assert.notEqual(sim.visits[0], "cread:" + c.source.noteId, "同一篇不再评");
});
test("[评论 2] AI 觉得不适合：记下跳过，不发、不占额度；没过检查：重写一次还不过就放弃，不转人工", async () => {
  const P = "cm2";
  await resetToday();
  await judged("cm2A", "小跳", P, { sourceNote: { title: "t", desc: "小跳的帖子正文内容", time: Date.now() - DAY } });
  await save(settingsFor(P));
  ai.hooks.comment = async () => ({ action: "skip", target: null, text: "", reason: "是商家推广" });
  try {
    await runOnce("小跳：AI 不评", async () => await logCount("comment", "小跳", "skip") > 0);
  } finally {
    ai.hooks = {};
  }
  let c = await getC("cm2A");
  assert.equal(c.comment.state, "skipped");
  assert.match(c.comment.reason, /商家推广/);
  assert.deepEqual(sim.visits, ["cread:" + c.source.noteId], "没发");
  assert.equal((await counters()).comment || 0, 0);
  let eng = await send({ type: "listEngagements" });
  assert.ok(!eng.items.some((x) => x.userId === "cm2A"), "没做的（AI 觉得不适合）默认不列");
  eng = await send({ type: "listEngagements", skipped: true });
  assert.equal(eng.items.find((x) => x.userId === "cm2A").state, "skipped", "勾上「也显示没做的」就列出来");
  await judged("cm2B", "小拦", P);
  const n0 = aiCalls("comment").length;
  ai.hooks.comment = async () => ({ action: "comment", target: null, text: "做得真好，我们公司最近在招设计师", reason: "" });
  try {
    await runOnce("小拦：两次都没过检查", async () => await logCount("comment", "小拦", "rejected") > 0);
  } finally {
    ai.hooks = {};
  }
  c = await getC("cm2B");
  assert.equal(aiCalls("comment").length - n0, 2, "重写过一次");
  assert.equal(c.comment.state, "skipped");
  assert.match(c.comment.reason, /招聘/);
  assert.ok(!sim.visits.some((v) => v.startsWith("cpost:")), "没发");
  assert.equal(c.status, "maybe", "不转人工");
  assert.equal((await status()).waiting, 0);
});
test("[评论 3] 回复楼中楼：只把能回的评论给 AI（不回我们联系过的人），AI 选了哪条就回哪条", async () => {
  const P = "cm3", U = "cm3A";
  await resetToday();
  await judged(U, "小楼", P);
  await seedJudged("cm3T", "小聊", P, "greeted", screenOf("yes", 90, "合适"), { greetedAt: Date.now(), chatUrl: "u" });
  const note = (await getC(U)).source.noteId;
  const cmt = (id, userId, content) => ({ id, userId, nickname: "网友" + id, content, likeCount: "2", createTime: Date.now() - DAY, inDom: true, subCount: 0, subs: [] });
  sim.commentPages[note] = { comments: [cmt("k1", "cm3T", "这个柜子的收纳设计好巧妙啊"), cmt("k2", "stranger", "墙面颜色好温柔，求色号")] };
  await save(settingsFor(P));
  let seen = "";
  ai.hooks.comment = async ({ prompt }) => {
    seen = prompt;
    return { action: "reply", target: 0, text: "同求色号，这个奶油色好耐看", reason: "" };
  };
  try {
    await runOnce("回复小楼帖子下的评论", async () => await logCount("comment", "小楼", "ok") > 0);
  } finally {
    ai.hooks = {};
  }
  assert.doesNotMatch(seen, /收纳设计好巧妙/, "我们打过招呼的人的评论没给 AI");
  assert.match(seen, /0\. 网友k2：墙面颜色好温柔/);
  const p = sim.posted.at(-1);
  assert.deepEqual(p.target, { id: "k2", userId: "stranger", nickname: "网友k2" }, "回复的是 AI 选的那条");
  const c = await getC(U);
  assert.equal(c.comment.kind, "reply");
  assert.equal(c.comment.replyTo.commentId, "k2");
});
test("[评论 4] 发了没确认到：记不确定，额度算用掉，当天不再评论；页面上确定没发：额度退回", async () => {
  const P = "cm4";
  await resetToday();
  await judged("cm4A", "小疑", P, { sourceNote: { title: "t", desc: "小疑的帖子正文内容", time: Date.now() - DAY } });
  await judged("cm4B", "小后", P, { sourceNote: { title: "t", desc: "小后的帖子正文内容", time: Date.now() - 5 * DAY } });
  const noteA = (await getC("cm4A")).source.noteId;
  sim.posts[noteA] = { ok: false, clicked: true, uncertain: true, reason: "点了发送，10 秒内没确认到自己的评论" };
  await save(settingsFor(P));
  await runOnce("小疑：没确认到", async () => await logCount("comment", "小疑", "uncertain") > 0);
  const c = await getC("cm4A");
  assert.equal(c.comment.state, "unknown");
  assert.equal((await counters()).comment, 1);
  assert.equal(await logCount("comment", "评论", "stopped"), 1);
  await runOnce("当天不再评论");
  assert.deepEqual(sim.visits, [], "小后今天不评");
  assert.equal((await getC("cm4B")).comment, void 0);
  await resetToday();
  const noteB = (await getC("cm4B")).source.noteId;
  sim.posts[noteB] = { ok: false, clicked: false, reason: "找不到评论输入框（可能关了评论），没发" };
  await runOnce("小后：页面上发不了", async () => await logCount("comment", "小后", "failed") > 0);
  assert.equal((await getC("cm4B")).comment.state, "failed");
  assert.equal((await counters()).comment || 0, 0, "确定没发：额度退回");
});
test("[评论 5] 发评论时弹出禁言：记不确定，整个插件暂停", async () => {
  const P = "cm5", U = "cm5A";
  await resetToday();
  await judged(U, "小禁", P);
  const note = (await getC(U)).source.noteId;
  sim.posts[note] = { ok: false, clicked: true, uncertain: true, reason: "小红书提示：禁言", block: { kind: "limit", reason: "小红书提示：禁言" } };
  await save(settingsFor(P));
  ensureWorker();
  store.runner = { ...store.runner || {}, lastInboxAt: Date.now(), nextPageAt: 0, nextAt: 0, commentNextAt: 0 };
  await send({ type: "start" });
  try {
    await waitFor(async () => (await status()).runner.pauseKind === "limit", 3e4, "因为禁言暂停");
  } finally {
    await stopRun();
  }
  assert.equal((await getC(U)).comment.state, "unknown");
});
test("[评论 6] 开关关了不评论；私信关着照常评论；已经评论过（页面上有我的评论）、打开帖子后人工改了他，都不发", async () => {
  const P = "cm6";
  await resetToday();
  await judged("cm6A", "小关", P);
  await save(settingsFor(P, { comment: { enabled: false } }));
  await runOnce("开关关了");
  assert.deepEqual(sim.visits, []);
  assert.equal((await getC("cm6A")).comment, void 0);
  sim.commentPages[(await getC("cm6A")).source.noteId] = { mine: true };
  await save(settingsFor(P, { mode: "screen_only" }));
  await runOnce("私信关着也照常评论：页面上已经有我的评论", async () => await logCount("comment", "小关", "already") > 0);
  assert.equal((await getC("cm6A")).comment.state, "already");
  assert.ok(!sim.visits.some((v) => v.startsWith("cpost:")));
  await judged("cm6B", "小改", P);
  sim.onReadNote = () => {
    sim.onReadNote = null;
    send({ type: "setCandidateStatus", userId: "cm6B", status: "do_not_contact" });
  };
  try {
    await runOnce("打开帖子后人工改了", async () => await logCount("comment", "小改", "skip") > 0);
  } finally {
    sim.onReadNote = null;
  }
  assert.ok(!sim.visits.some((v) => v.startsWith("cpost:")), "没发");
  assert.equal((await getC("cm6B")).status, "do_not_contact");
});
test("[评论 7] 楼中楼不回联系过的人：开场白发送结果不确定（需人工、没有 greetedAt）的人，也不交给 AI", async () => {
  const P = "cm7", U = "cm7A";
  await resetToday();
  await judged(U, "小七", P);
  await seedJudged("cm7N", "小疑", P, "needs_human", screenOf("yes", 90, "合适"), { lastOutboundAt: Date.now() - 6e5, handoffReason: "发送结果不确定" });
  await db.add("messages", { userId: "cm7N", direction: "out", text: "你好", at: Date.now() - 6e5, by: "ai", sendState: "unknown", kind: "greet" });
  const note = (await getC(U)).source.noteId;
  const cmt = (id, userId, content) => ({ id, userId, nickname: "网友" + id, content, likeCount: "5", createTime: Date.now() - DAY, inDom: true, subCount: 0, subs: [] });
  sim.commentPages[note] = { comments: [cmt("n1", "cm7N", "这个柜子的收纳设计好巧妙啊"), cmt("n2", "stranger", "墙面颜色好温柔，求色号")] };
  await save(settingsFor(P));
  let seen = "";
  ai.hooks.comment = async ({ prompt }) => {
    seen = prompt;
    return { action: "comment", target: null, text: "奶油色墙面配原木柜子好温柔，求个色号", reason: "" };
  };
  try {
    await runOnce("评论小七的帖子", async () => await logCount("comment", "小七", "ok") > 0);
  } finally {
    ai.hooks = {};
  }
  assert.doesNotMatch(seen, /收纳设计好巧妙/, "私信过（结果不确定）的人的评论没交给 AI");
  assert.match(seen, /墙面颜色好温柔/);
});
test("[评论 8] 读帖子、AI 写的这一两分钟里关掉了留言：发之前按最新设置再查一次，不发，占位撤掉", async () => {
  const P = "cm8", U = "cm8A";
  await resetToday();
  await judged(U, "小八", P);
  await save(settingsFor(P));
  sim.onReadNote = () => {
    sim.onReadNote = null;
    send({ type: "setSwitches", comment: false });
  };
  try {
    await runOnce("读帖子时关掉了留言", async () => await logCount("comment", "小八", "skip") > 0);
  } finally {
    sim.onReadNote = null;
  }
  assert.ok(!sim.visits.some((v) => v.startsWith("cpost:")), "没发");
  assert.equal((await getC(U)).comment, void 0, "占位撤掉了（以后开了留言还能评）");
  assert.equal((await counters()).comment || 0, 0);
});
test("[评论 9] 每天硬上限、打开帖子次数上限、下班时间：都不评", async () => {
  const P = "cm9", U = "cm9A";
  await judged(U, "小九", P);
  await save(settingsFor(P));
  const setToday = (patch) => db.update("counters", today(), (c) => ({ ...c || { day: today() }, comment: 0, commentLook: 0, commentFailStreak: 0, ...patch }));
  await setToday({ comment: 3 });
  await runOnce("今天已经评了 3 条（上限 3）");
  assert.deepEqual(sim.visits, [], "到上限不评");
  await setToday({ commentLook: 9 });
  await runOnce("今天为评论打开帖子 9 次（上限 3 × 3）");
  assert.deepEqual(sim.visits, [], "打开次数到上限不评");
  await setToday({});
  const h = (new Date()).getHours();
  const hh = (x) => String((x + 24) % 24).padStart(2, "0") + ":00";
  await save({ ...settingsFor(P), workHours: { start: hh(h + 2), end: hh(h + 3), browseOutside: true } });
  await runOnce("下班时间（开了「下班也搜人、看主页」）");
  assert.ok(!sim.visits.some((v) => v.startsWith("cread:") || v.startsWith("cpost:")), "下班不评");
  assert.equal((await getC(U)).comment, void 0);
});
const qualifiedJudged = (uid, nick, pos, extra = {}) => seedJudged(uid, nick, pos, "qualified", screenOf("yes", 90, "合适"), {
  sourceNote: { title: nick + "的帖子", desc: nick + "的帖子正文：小户型改造", time: Date.now() - 2 * DAY },
  ...extra
});
const warmSettings = (P, extra = {}) => ({ ...settingsFor(P), mode: "auto", ...extra });
const notice = (id, type, userId, text = "") => ({ id, type, userId, nickname: "", text, time: Math.floor(Date.now() / 1e3), noteId: "" });
test("[暖场 1] 留言开着：合适的人先留言、不直接私信；对方互动 2 回以后 AI 判断可以，才私信", async () => {
  const P = "wm1", U = "wm1A";
  await resetToday();
  await qualifiedJudged(U, "小暖", P);
  await save(warmSettings(P));
  await runOnce("合适的人先留言", async () => await logCount("comment", "小暖", "ok") > 0);
  assert.deepEqual(sim.visits, ["cread:src小暖", "cpost:src小暖"], "先留言，没打招呼");
  await runOnce("留言后还没互动：不私信");
  assert.ok(!sim.visits.some((v) => v.startsWith("send:")), "没私信");
  sim.notices = { mentions: [notice("n1", "comment/comment", U, "谢谢夸奖～"), notice("n9", "comment/item", "someone")], likes: [notice("n2", "liked/comment", U)], connections: [] };
  const warm0 = aiCalls("warm").length;
  try {
    await runOnce("看通知页", async () => await logCount("notice", "通知页", "ok") > 0 && await logCount("warm", "小暖") > 0, { notice: true });
  } finally {
    sim.notices = {};
  }
  assert.deepEqual(sim.visits, ["notice:mentions", "notice:likes", "notice:connections"]);
  let c = await getC(U);
  assert.deepEqual(c.interactions.map((x) => x.kind), ["回复了我们的评论", "赞了我们的评论"]);
  await runOnce("AI 判断可以私信，接着打招呼", async () => await logCount("greet", "小暖", "ok") > 0);
  assert.equal(aiCalls("warm").length - warm0, 1);
  assert.match(aiCalls("warm").at(-1).prompt, /回复了我们的评论：「谢谢夸奖～」/, "AI 看到了他的回复");
  c = await getC(U);
  assert.equal(c.warm.dm, true);
  assert.equal(c.warm.n, 2);
  assert.equal(c.status, "greeted");
});
test("[暖场 2] 合适的人留言满 1 天还没互动：AI 判断，说先不私信就不私信；以后互动够了再判断", async () => {
  const P = "wm2", U = "wm2A";
  await resetToday();
  await qualifiedJudged(U, "小冷", P, { comment: { state: "sent", noteId: "src小冷", noteTitle: "t", text: "墙面颜色好温柔，是什么漆呀", at: Date.now() - 2 * DAY } });
  await save(warmSettings(P));
  ai.hooks.warm = async () => ({ dm: false, reason: "还看不出兴趣" });
  try {
    await runOnce("满 1 天：AI 判断", async () => await logCount("warm", "小冷", "skip") > 0);
  } finally {
    ai.hooks = {};
  }
  let c = await getC(U);
  assert.deepEqual([c.warm.dm, c.warm.n], [false, 0]);
  await runOnce("AI 说先不私信：不私信");
  assert.ok(!sim.visits.some((v) => v.startsWith("send:")));
  await patchC(U, { interactions: [{ id: "a", kind: "关注了我们" }, { id: "b", kind: "赞了我们的帖子" }] });
  await runOnce("互动够 2 回：再判断一次，可以就私信", async () => await logCount("greet", "小冷", "ok") > 0);
  c = await getC(U);
  assert.deepEqual([c.warm.dm, c.warm.n], [true, 2]);
});
test("[暖场 3] 留言关着：合适的人照常直接私信；留言没发出去（AI 觉得不适合）：也照常私信", async () => {
  const P = "wm3";
  await resetToday();
  await qualifiedJudged("wm3A", "小直", P);
  await save(warmSettings(P, { comment: { enabled: false } }));
  await runOnce("留言关着：直接私信", async () => await logCount("greet", "小直", "ok") > 0);
  assert.ok(!sim.visits.some((v) => v.startsWith("cread:")), "没去留言");
  await qualifiedJudged("wm3B", "小跳", P, { comment: { state: "skipped", reason: "AI 觉得不适合评论", at: Date.now() } });
  await save(warmSettings(P));
  await runOnce("留言没发出去：照常私信", async () => await logCount("greet", "小跳", "ok") > 0);
});
test("[暖场 4] 待定的人留过言、互动够 2 回、AI 判断可以：改成合适，接着私信", async () => {
  const P = "wm4", U = "wm4A";
  await resetToday();
  await judged(U, "小待", P, {
    comment: { state: "sent", noteId: "src小待", noteTitle: "t", text: "这个配色好舒服，是什么颜色", at: Date.now() - 36e5 },
    interactions: [{ id: "x", kind: "回复了我们的留言", text: "谢谢" }, { id: "y", kind: "关注了我们" }]
  });
  await save(warmSettings(P));
  await runOnce("待定的人互动够了：判断、私信", async () => await logCount("greet", "小待", "ok") > 0);
  const c = await getC(U);
  assert.equal(c.warm.dm, true);
  assert.equal(c.status, "greeted");
});
test("[暖场 5] 每天最多评论填 0（没关开关）：当作留言关着，合适的人照常直接私信，也不看通知页", async () => {
  const P = "wm5";
  await resetToday();
  await qualifiedJudged("wm5A", "小零", P, { comment: { state: "sent", noteId: "x", text: "好看", at: Date.now() - 6e5 } });
  await qualifiedJudged("wm5B", "小直", P);
  await save(warmSettings(P, { limits: { ...settingsFor(P).limits, commentPerDay: 0 } }));
  await runOnce("额度 0：直接私信", async () => await logCount("greet", "小直", "ok") > 0 || await logCount("greet", "小零", "ok") > 0, { notice: true });
  assert.ok(!sim.visits.some((v) => v.startsWith("notice:") || v.startsWith("cread:")), "没看通知页、没去留言");
});
test("[暖场 6] AI 说先不私信：留言关掉也不私信；你手动标为合适就放行；让 AI 重新判断会清掉旧判断", async () => {
  const P = "wm6", U = "wm6A";
  await resetToday();
  await qualifiedJudged(U, "小否", P, { comment: { state: "sent", noteId: "x", text: "好看", at: Date.now() - 2 * DAY }, warm: { dm: false, reason: "回复说别打扰", at: Date.now(), n: 2 } });
  await save(warmSettings(P, { comment: { enabled: false } }));
  await runOnce("关掉留言：还是不私信");
  assert.ok(!sim.visits.some((v) => v.startsWith("send:")), "AI 否决过的人没被私信");
  await send({ type: "setCandidateStatus", userId: U, status: "qualified" });
  let c = await getC(U);
  assert.equal(c.warm.dm, true, "手动标为合适：放行");
  await runOnce("放行以后私信", async () => await logCount("greet", "小否", "ok") > 0);
  await qualifiedJudged("wm6B", "小重", P, { comment: { state: "sent", noteId: "y", text: "好看", at: Date.now() - 2 * DAY }, warm: { dm: false, n: 0 } });
  await send({ type: "rescreen", userId: "wm6B" });
  c = await getC("wm6B");
  assert.equal(c.warm, void 0, "重新判断：旧的私信判断作废");
});
test("[暖场 7] 你手动设成待定的人：互动够了 AI 说可以，也不自动改成合适、不私信", async () => {
  const P = "wm7", U = "wm7A";
  await resetToday();
  await judged(U, "小手", P, {
    manualStatus: true,
    comment: { state: "sent", noteId: "src小手", noteTitle: "t", text: "这个配色好舒服，是什么颜色", at: Date.now() - 36e5 },
    interactions: [{ id: "x", kind: "回复了我们的留言", text: "谢谢" }, { id: "y", kind: "关注了我们" }]
  });
  await save(warmSettings(P));
  await runOnce("判断要不要私信", async () => await logCount("warm", "小手") > 0);
  const c = await getC(U);
  assert.equal(c.warm.dm, true);
  assert.equal(c.status, "maybe", "还是你设的待定");
  assert.ok(!sim.visits.some((v) => v.startsWith("send:")));
});
test("[暖场 8] AI 说先不私信的人不算积压：攒满了也照样去找新的人", async () => {
  const P = "wm8";
  await resetToday();
  await qualifiedJudged("wm8A", "小积", P, { comment: { state: "sent", noteId: "x", text: "好看", at: Date.now() - 2 * DAY }, warm: { dm: false, n: 0 } });
  const base = settingsFor(P, { limits: { searchPerDay: 5 } });
  await save({ ...base, mode: "auto", search: { ...base.search, maxBacklog: 1 } });
  await runOnce("积压只有被否决的人：照样搜索", async () => sim.visits.includes("search:kw"));
  assert.ok(sim.visits.includes("search:kw"));
});
