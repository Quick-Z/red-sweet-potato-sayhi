import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
const realNow = Date.now;
const t0 = realNow();
Date.now = () => t0 + (realNow() - t0) * 60;
const store = {};
const ME = "me0000000000000000000000";
const sim = { visits: [], chats: {}, sendResult: {}, sendArgs: [], focused: false, onWindowsGet: null, notices: {} };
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
    case "pageReadNote":
      sim.visits.push("note:" + args[0]);
      return { ok: false, gone: true, reason: "帖子不见了" };
    case "pageReadProfile":
      sim.visits.push("profile:" + args[0]);
      return { ok: false, gone: true, reason: "用户不存在" };
    case "pageReadChatList": {
      sim.visits.push("inbox");
      const items = Object.entries(sim.chats).map(([uid, msgs]) => ({
        userId: uid,
        kind: "c2c",
        name: uid,
        summary: msgs.length ? msgs[msgs.length - 1].text : "",
        timeText: "刚刚",
        unread: "",
        avatar: (sim.avatars || {})[uid] || ""
      }));
      return { ok: true, items };
    }
    case "pageReadChat": {
      const uid = args[0] || chatKey(tab.url);
      sim.visits.push("chat:" + uid);
      return { ok: true, ready: true, userId: uid, messages: sim.chats[uid] || [], hint: "", canSend: true };
    }
    case "pageSendChat": {
      const uid = chatKey(tab.url);
      sim.sendArgs.push({ uid, args });
      if (sim.sendResult[uid]) {
        sim.visits.push("sendskip:" + uid);
        return sim.sendResult[uid];
      }
      sim.visits.push("send:" + uid);
      (sim.chats[uid] = sim.chats[uid] || []).push({ remoteId: `${uid}.out${sim.visits.length}`, direction: "out", text: args[0] });
      return { ok: true, sent: true };
    }
    case "pageLikeNote":
      sim.visits.push("like:" + args[0]);
      return { ok: true, clicked: true };
    case "pageReadNotices":
      sim.visits.push("notice:" + args[0]);
      return { ok: true, key: args[0], items: sim.notices[args[0]] || [] };
    case "pageOpenNoticeTab":
      return { ok: true };
    case "pageReadNoteComments":
      sim.visits.push("cread:" + args[0]);
      return { ok: true, me: ME, loaded: true, mine: false, comments: [], note: { noteId: args[0], title: "t", desc: "正文", tags: [], userId: "", nickname: "", time: Date.now(), commentCount: "0" } };
    case "pagePostComment":
      sim.visits.push("cpost:" + args[0]);
      return { ok: true, clicked: true, commentId: "c-" + args[0] };
    default:
      throw new Error("unexpected injected function " + name);
  }
}
const ai = { calls: [], hooks: {}, bodies: [] };
const feishu = { messages: [] };
const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
const reply = (message, extra = {}) => ({ message, intent: "undecided", handoff: false, summary: "", nextStep: "", ...extra });
const DEFAULT_OUT = {
  opener: () => ({ message: "你好" }),
  reply: () => reply("在的"),
  draft: () => ({ message: "你好呀，看到你发的图了", note: "" }),
  plan: () => ({ keywords: ["计划词"] }),
  prescreen: () => ({ items: [] }),
  screen: () => ({ fit: "no", score: 10, reasons: ["不相关"], risks: [], persona: "不相关的人" })
};
globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  if (u.host === "ai.test") {
    const body = JSON.parse(init.body);
    const prompt = body.messages.map((m) => typeof m.content === "string" ? m.content : m.content.map((p) => p.text || "").join("\n")).join("\n");
    const nick = (prompt.match(/昵称：(.*)/) || [])[1] || "";
    const kind = /第一条私信/.test(prompt) ? "opener" : /替用户回复/.test(prompt) ? "reply" : /帮他想一条小红书私信回复/.test(prompt) ? "draft" : /生成 3/.test(prompt) ? "plan" : /挑出值得/.test(prompt) ? "prescreen" : "screen";
    const key = nick ? `${kind}:${nick}` : kind;
    ai.calls.push(key);
    ai.bodies.push({ key, body });
    const hook = ai.hooks[key] || ai.hooks[kind];
    const out = hook ? await hook({ prompt, body }) : DEFAULT_OUT[kind]();
    if (out instanceof Response) return out;
    return json({ choices: [{ message: { content: typeof out === "string" ? out : JSON.stringify(out) } }] });
  }
  if (u.host === "open.feishu.cn") {
    const path = u.pathname.replace("/open-apis", "");
    if (path.endsWith("/tenant_access_token/internal")) return json({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (path === "/im/v1/messages") {
      feishu.messages.push(JSON.parse(JSON.parse(init.body).content));
      return json({ code: 0, data: {} });
    }
  }
  throw new Error("unexpected fetch " + url);
};
let onMessage = null;
const tabs = new Map();
let nextTabId = 100;
const notifications = [];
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
    get: async (id) => {
      if (sim.onWindowsGet) {
        const f = sim.onWindowsGet;
        sim.onWindowsGet = null;
        await f();
      }
      return { id, focused: sim.focused, state: "minimized" };
    },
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
  notifications: { create: async (id, o) => {
    notifications.push({ id, title: o.title, message: o.message });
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
  console.log("candidates", JSON.stringify(items.map((c) => [c.userId, c.status])));
  console.log("visits", JSON.stringify(sim.visits));
  console.log("ai", JSON.stringify(ai.calls.slice(-20)));
  console.log("log", JSON.stringify(log.items.slice(0, 10).map((a) => [a.type, a.target, a.result, a.detail])));
  throw new Error("等待超时：" + what);
}
await import("../extension/background.js");
const { db } = await import("../extension/lib/db.js");
const status = () => send({ type: "status" });
const getC = (userId) => send({ type: "getCandidate", userId });
const logs = async () => (await send({ type: "log", limit: 1e3 })).items;
const hasLog = async (type, target, result, re = /./) => (await logs()).some((a) => a.type === type && a.target === target && (result instanceof RegExp ? result.test(a.result) : a.result === result) && re.test(a.detail));
const logCount = async (type, target) => (await logs()).filter((a) => a.type === type && a.target === target).length;
const outMsgs = (r) => r.messages.filter((m) => m.direction === "out");
const visitsOf = (uid) => sim.visits.filter((v) => v.endsWith(":" + uid));
const totalCount = async (kind) => (await db.all("counters")).reduce((n, c) => n + (c[kind] || 0), 0);
const replyCount = () => totalCount("reply");
const T = Date.now() - 36e5;
const chatUrlOf = (uid) => `https://www.xiaohongshu.com/chat?openUid=${uid}`;
async function seed(c) {
  await db.put("candidates", { nickname: c.userId, createdAt: T, updatedAt: T, statusAt: T, ...c });
}
async function seedChatting(userId, nickname, positionId, extra = {}) {
  await seed({ userId, nickname, positionId, status: "chatting", greetedAt: T, chatUrl: chatUrlOf(userId), replyDueAt: 1, aiRounds: 0, lastInboundAt: T, ...extra });
  await db.add("messages", { userId, direction: "out", text: "你好", at: T, by: "ai", sendState: "sent", kind: "greet" });
  sim.chats[userId] = [{ remoteId: userId + ".1", direction: "out", text: "你好" }, { remoteId: userId + ".2", direction: "in", text: "你好，有什么事吗？" }];
}
async function seedNeedsCheck(userId, nickname, positionId, chat) {
  await seed({ userId, nickname, positionId, status: "greeted", greetedAt: T, chatUrl: chatUrlOf(userId), needsCheck: true, aiRounds: 0 });
  await db.add("messages", { userId, direction: "out", text: "你好", at: T, by: "ai", sendState: "sent", kind: "greet" });
  sim.chats[userId] = chat || [{ remoteId: userId + ".1", direction: "out", text: "你好" }, { remoteId: userId + ".2", direction: "in", text: "你好呀" }];
}
const ALL_DAY = { start: "00:00", end: "00:00", browseOutside: true };
const BASE = {
  mode: "auto",
  ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" } },
  feishu: { appId: "a", appSecret: "s", notifyType: "chat_id", notifyId: "oc_x" },
  local: { enabled: false },
  limits: { profilePerDay: 500, greetPerDay: 200, searchPerDay: 200, notePerDay: 500 },
  search: { minPool: 5, prescreen: false, readSourceNote: false, researchHours: 12, maxBacklog: 100 },
  pace: { restEvery: 0, opDelayMin: 10, opDelayMax: 10 },
  replyDelay: { min: 0, max: 0 },
  maxAiRounds: 10,
  inboxCheck: { start: "00:00", end: "00:00", min: 120, max: 120 },
  workHours: ALL_DAY
};
function settingsFor(posId, { pos = {}, ...over } = {}) {
  return { ...BASE, ...over, positions: [{ id: posId, prompt: "找设计师，打个招呼", keywords: ["关键词" + posId], enabled: true, target: 0, ...pos }] };
}
async function settle(what = "主循环停下") {
  await waitFor(async () => !(await status()).runner.pumping, 2e4, what);
}
async function waitSettled(what) {
  await waitFor(async () => {
    const st = await status();
    return !st.runner.pumping && st.runner.nextAt > Date.now();
  }, 2e4, what);
  return status();
}
function ensureWorker() {
  const r = store.runner || {};
  if (r.workerTabId != null && tabs.has(r.workerTabId)) return;
  const t = { id: nextTabId++, url: "https://www.xiaohongshu.com/explore", status: "complete", windowId: 1 };
  tabs.set(t.id, t);
  store.runner = { ...r, workerTabId: t.id, workerWindowId: 1, workerMode: "window" };
}
async function startRun(settings, runnerPatch = {}) {
  await send({ type: "saveSettings", settings });
  ensureWorker();
  store.runner = { ...store.runner || {}, lastInboxAt: Date.now(), nextPageAt: 0, ...runnerPatch };
  sim.visits = [];
  await send({ type: "start" });
}
async function stopRun() {
  await send({ type: "stop" });
  await settle();
}
const IMG = "https://msg-img.xhscdn.com/1040g07o328a1aalg6q005qjgdj9ks301dmb85h0?imageView2/2/format/jpg";
const pausedByUser = () => {
  store.runner = { ...store.runner || {}, running: true, paused: true, pauseKind: "user", pauseReason: "已手动暂停", nextAt: 0, nextManualAt: 0 };
};
const draftOf = async (uid) => (await getC(uid)).draft;
const waitDraft = (uid, states, what) => waitFor(async () => states.includes((await draftOf(uid) || {}).state), 2e4, what);
async function prepare(settings) {
  await send({ type: "saveSettings", settings });
  ensureWorker();
  sim.visits = [];
}
async function seedNeedsHuman(userId, nickname, positionId, extra = {}) {
  await seed({ userId, nickname, positionId, status: "needs_human", greetedAt: T, chatUrl: chatUrlOf(userId), handoffReason: "插件打开他的会话两次都没读到完整内容", aiRounds: 3, ...extra });
  await db.add("messages", { userId, direction: "out", text: "hello~", at: T, by: "ai", sendState: "sent", kind: "greet", remoteId: userId + ".1" });
  await db.add("messages", { userId, direction: "in", text: "你好呀", at: T, by: "unknown", sendState: "received", remoteId: userId + ".2" });
  sim.chats[userId] = [
    { remoteId: userId + ".1", direction: "out", text: "hello~" },
    { remoteId: userId + ".2", direction: "in", text: "你好呀" },
    { remoteId: userId + ".3", direction: "in", text: "[图片]", ctype: "image", images: [IMG] }
  ];
}
test("[手动 1] 暂停时点「同步私信」：只做这一次（看私信列表、马上打开有变化的会话），做完还是暂停，也不自动回复", async () => {
  const P = "pm1";
  await seed({ userId: "m1u", nickname: "小M1", positionId: P, status: "greeted", greetedAt: T, chatUrl: chatUrlOf("m1u"), aiRounds: 0 });
  await db.add("messages", { userId: "m1u", direction: "out", text: "你好", at: T, by: "ai", sendState: "sent", kind: "greet", remoteId: "m1u.1" });
  sim.chats.m1u = [{ remoteId: "m1u.1", direction: "out", text: "你好" }, { remoteId: "m1u.2", direction: "in", text: "在的" }];
  await prepare(settingsFor(P));
  pausedByUser();
  const res = await send({ type: "syncModule", module: "chat" });
  assert.equal(res.error, void 0, res.error);
  assert.equal(res.ok, true);
  await waitFor(async () => sim.visits.includes("chat:m1u"), 2e4, "打开了有变化的会话");
  await waitFor(async () => (await status()).modules.chat.state === "idle", 2e4, "同步做完");
  await settle();
  const st = await status();
  assert.equal(st.runner.paused, true, "做完还是暂停");
  assert.equal(st.runner.pauseKind, "user");
  assert.ok(st.modules.chat.lastAt > 0, "记下了上次同步时间");
  assert.deepEqual(sim.visits.filter((v) => !v.startsWith("notice:")), ["inbox", "chat:m1u"], "只看了列表和他的会话：" + JSON.stringify(sim.visits));
  const r = await getC("m1u");
  assert.ok(r.messages.some((m) => m.direction === "in" && m.text === "在的"), "记下了他的新消息");
  assert.equal(r.candidate.status, "chatting");
  assert.ok(!sim.visits.some((v) => v.startsWith("send:")), "暂停着，没有自动回复");
});
test("[手动 2] 被小红书拦住（要验证）时点同步：直接告诉你不能同步，不打开页面", async () => {
  await prepare(settingsFor("pm2"));
  store.runner = { ...store.runner || {}, running: true, paused: true, pauseKind: "verify", pauseReason: "小红书要求安全验证：拖动滑块" };
  for (const module of ["chat", "like", "comment"]) {
    const res = await send({ type: "syncModule", module });
    assert.match(res.error || "", /现在不能同步/, module);
  }
  const st = await status();
  assert.match(st.modules.blocked, /安全验证/);
  await sleep(300);
  assert.deepEqual(sim.visits, [], "没打开任何页面");
});
test("[图片 1] 对方发了图片：记成「[图片]」带地址；AI 写回复时把图片附上（给能看图的 AI 看）", async () => {
  const P = "pi1";
  await seedChatting("i1u", "小I1", P);
  sim.chats.i1u.push({ remoteId: "i1u.3", direction: "in", text: "[图片]", ctype: "image", images: [IMG] });
  try {
    await startRun(settingsFor(P));
    await waitFor(async () => ai.calls.includes("reply:小I1"), 2e4, "AI 写回复");
    await waitFor(async () => sim.visits.includes("send:i1u"), 2e4, "回复发出");
  } finally {
    await stopRun();
  }
  const r = await getC("i1u");
  const img = r.messages.find((m) => m.remoteId === "i1u.3");
  assert.ok(img, "图片消息记下来了");
  assert.equal(img.text, "[图片]");
  assert.equal(img.ctype, "image");
  assert.deepEqual(img.images, [IMG]);
  const body = ai.bodies.filter((b) => b.key === "reply:小I1").pop().body;
  const parts = body.messages[1].content;
  assert.ok(Array.isArray(parts), "用户消息带图片时是数组");
  assert.deepEqual(parts.filter((p) => p.type === "image_url").map((p) => p.image_url.url), [IMG]);
  assert.match(parts[0].text, /对方：\[图片1\]/, "聊天记录里标了图片1");
});
test("[草稿 1] 需人工的人：点「AI 帮我写回复」→ 先同步他的会话 → AI 写好草稿（不自动发）→ 你改过点发送 → 发出、交回 AI 接着聊（轮数清零）", async () => {
  const P = "pd1";
  await seedNeedsHuman("d1u", "小D1", P);
  const before = await replyCount();
  await prepare(settingsFor(P));
  pausedByUser();
  const res = await send({ type: "draftReply", userId: "d1u" });
  assert.equal(res.error, void 0, res.error);
  await waitDraft("d1u", ["ready"], "草稿写好");
  let r = await getC("d1u");
  assert.equal(r.draft.text, "你好呀，看到你发的图了");
  assert.ok(sim.visits.includes("chat:d1u"), "写之前先同步了他的会话");
  assert.ok(r.messages.some((m) => m.remoteId === "d1u.3" && m.ctype === "image"), "同步时记下了图片");
  assert.ok(!sim.visits.some((v) => v.startsWith("send:")), "草稿不会自动发");
  assert.equal(r.candidate.status, "needs_human", "同步不改人工在管的人的状态");
  assert.equal(r.canSend.ok, true, r.canSend.why);
  const draftBody = ai.bodies.filter((b) => b.key === "draft:小D1").pop().body;
  assert.ok(Array.isArray(draftBody.messages[1].content) && draftBody.messages[1].content.some((p) => p.type === "image_url"), "写草稿时也附上了图片");
  const text = "你好，我们是佛山的公司，在找做网站的同事，想问问你有没有兴趣聊聊？";
  const s = await send({ type: "sendDraft", userId: "d1u", text });
  assert.equal(s.error, void 0, s.error);
  await waitDraft("d1u", ["sent", "send_failed", "unknown", "stale"], "发送做完");
  r = await getC("d1u");
  assert.equal(r.draft.state, "sent", JSON.stringify(r.draft));
  assert.deepEqual(sim.sendArgs.filter((x) => x.uid === "d1u").map((x) => x.args[0]), [text], "发的是你改过的那句");
  const out = r.messages.filter((m) => m.direction === "out" && m.kind === "manual");
  assert.equal(out.length, 1);
  assert.equal(out[0].by, "human");
  assert.equal(out[0].sendState, "sent");
  assert.equal(r.candidate.status, "chatting", "交回给 AI 接着聊");
  assert.equal(r.candidate.aiRounds, 0, "AI 轮数重新算");
  assert.equal(r.candidate.handledAt, 0);
  assert.equal(await replyCount(), before + 1, "算进联系人私信");
  assert.equal((await status()).runner.paused, true, "还是暂停着");
});
test("[草稿 2] 发送前的硬检查：他还没回过（只有开场白）、有红线词、今天联系人私信到上限，都直接告诉你，不排队", async () => {
  const P = "pd2";
  await seed({ userId: "d2a", nickname: "小D2a", positionId: P, status: "greeted", greetedAt: T, chatUrl: chatUrlOf("d2a") });
  await db.add("messages", { userId: "d2a", direction: "out", text: "你好", at: T, by: "ai", sendState: "sent", kind: "greet" });
  await seedNeedsHuman("d2b", "小D2b", P);
  await prepare(settingsFor(P));
  pausedByUser();
  let res = await send({ type: "sendDraft", userId: "d2a", text: "在吗？" });
  assert.match(res.error || "", /还没回复过/);
  assert.equal((await getC("d2a")).canSend.ok, false);
  res = await send({ type: "sendDraft", userId: "d2b", text: "方便的话加我微信细聊" });
  assert.match(res.error || "", /不能发/);
  await prepare(settingsFor(P, { limits: { ...BASE.limits, replyPerDay: 0 } }));
  res = await send({ type: "sendDraft", userId: "d2b", text: "你好，方便聊聊吗？" });
  assert.match(res.error || "", /上限/);
  await sleep(300);
  assert.ok(!sim.visits.some((v) => v.endsWith("d2a") || v.endsWith("d2b")), "一个页面都没开：" + JSON.stringify(sim.visits));
});
test("[草稿 3] 草稿写好以后他又发了新消息：点发送时先停下让你看（不发）；你再点一次发送才发", async () => {
  const P = "pd3";
  await seedNeedsHuman("d3u", "小D3", P);
  await prepare(settingsFor(P));
  pausedByUser();
  await send({ type: "draftReply", userId: "d3u" });
  await waitDraft("d3u", ["ready"], "草稿写好");
  sim.chats.d3u.push({ remoteId: "d3u.9", direction: "in", text: "你们是做什么的？" });
  await send({ type: "sendDraft", userId: "d3u", text: "你好呀，看到你发的图了" });
  await waitDraft("d3u", ["stale", "sent", "send_failed"], "发送前核对");
  let r = await getC("d3u");
  assert.equal(r.draft.state, "stale", JSON.stringify(r.draft));
  assert.match(r.draft.error, /又发了新消息/);
  assert.ok(!sim.visits.includes("send:d3u"), "没有发");
  assert.ok(r.messages.some((m) => m.remoteId === "d3u.9"), "他的新消息记下来了");
  await send({ type: "sendDraft", userId: "d3u", text: "我们是佛山做外贸的公司，想找做网站的同事" });
  await waitDraft("d3u", ["sent", "send_failed", "unknown"], "再点一次发送");
  r = await getC("d3u");
  assert.equal(r.draft.state, "sent", JSON.stringify(r.draft));
  assert.ok(sim.visits.includes("send:d3u"));
});
test("[草稿 4] 有意向的人：发完还是「有意向」（目标人数按它算），AI 不自动回；「不用了」清掉草稿", async () => {
  const P = "pd4";
  await seedNeedsHuman("d4u", "小D4", P, { status: "interested", handledAt: 0 });
  await prepare(settingsFor(P));
  pausedByUser();
  await send({ type: "draftReply", userId: "d4u" });
  await waitDraft("d4u", ["ready"], "草稿写好");
  await send({ type: "sendDraft", userId: "d4u", text: "好的，稍后我们负责人跟你细聊" });
  await waitDraft("d4u", ["sent", "send_failed", "unknown", "stale"], "发送做完");
  let r = await getC("d4u");
  assert.equal(r.draft.state, "sent");
  assert.equal(r.candidate.status, "interested");
  await send({ type: "discardDraft", userId: "d4u" });
  r = await getC("d4u");
  assert.equal(r.draft, null);
});
test("[草稿 5] 写草稿期间点了暂停以外的「不用了」：AI 写完也不会把草稿写回来；在聊的人交回 AI 按设置回复", async () => {
  const P = "pd5";
  await seedChatting("d5u", "小D5", P, { replyDueAt: 0 });
  let release;
  const gate = new Promise((r2) => {
    release = r2;
  });
  ai.hooks["draft:小D5"] = async () => {
    await gate;
    return { message: "写晚了的草稿", note: "" };
  };
  try {
    await prepare(settingsFor(P));
    pausedByUser();
    await send({ type: "draftReply", userId: "d5u" });
    await waitDraft("d5u", ["writing"], "AI 在写");
    await send({ type: "discardDraft", userId: "d5u" });
    release();
    await settle();
  } finally {
    delete ai.hooks["draft:小D5"];
  }
  const r = await getC("d5u");
  assert.equal(r.draft, null, "草稿没被写回来");
  assert.ok(r.candidate.replyDueAt > 0, "对方最后一条还没回：交回 AI，排了回复时间");
});
test("[联系人上限] 每天最多给联系人发 1 条：两个人都到点了，只回一个，另一个等明天；待命时说明原因", async () => {
  const P = "pq1";
  await seedChatting("q1a", "小Q1a", P);
  await seedChatting("q1b", "小Q1b", P);
  const already = await db.get("counters", (await status()).today) || {};
  try {
    await startRun(settingsFor(P, { limits: { ...BASE.limits, replyPerDay: (already.reply || 0) + 1 } }));
    await waitFor(async () => sim.visits.filter((v) => v === "send:q1a" || v === "send:q1b").length >= 1, 2e4, "回了一个");
    const st = await waitSettled("待命");
    assert.match(st.runner.phaseInfo, /联系人的私信.*上限/, st.runner.phaseInfo);
  } finally {
    await stopRun();
  }
  assert.equal(sim.visits.filter((v) => v === "send:q1a" || v === "send:q1b").length, 1, JSON.stringify(sim.visits));
});
test("[排程] 没事做时按「检查新私信」的间隔醒来，不是一歇 10 分钟", async () => {
  const P = "pw1";
  await seed({ userId: "w1u", nickname: "小W1", positionId: P, status: "greeted", greetedAt: T, chatUrl: chatUrlOf("w1u"), aiRounds: 0 });
  sim.chats.w1u = [{ remoteId: "w1u.1", direction: "out", text: "你好" }];
  try {
    await startRun(settingsFor(P, { inboxCheck: { start: "00:00", end: "00:00", min: 3, max: 3 }, pos: { keywords: [] } }), { lastInboxAt: Date.now() });
    const st = await waitSettled("待命");
    assert.equal(st.runner.phase, "idle", st.runner.phaseInfo);
    const wake = st.runner.nextAt;
    assert.ok(wake <= st.runner.lastInboxAt + 3.5 * 6e4, `该看私信时就醒：${wake - st.runner.lastInboxAt}ms`);
    assert.ok(wake - Date.now() < 9 * 6e4, "不是 10 分钟");
  } finally {
    await stopRun();
  }
});
test("[同步点赞] 赞过的人在通知页赞了我们：记成「对方回应」，点赞页看得到；同步评论只看「评论和@」", async () => {
  const P = "pl1";
  const likeAt = Date.now() - 6e5;
  await seed({ userId: "l1u", nickname: "小L1", positionId: P, status: "qualified", like: { state: "liked", at: likeAt, noteId: "n1", noteTitle: "我的作品" } });
  sim.notices = {
    mentions: [],
    likes: [{ id: "nt1", type: "liked/item", title: "赞了你的笔记", time: Math.floor(Date.now() / 1e3), userId: "l1u", nickname: "小L1", text: "", noteId: "mine1" }],
    connections: [{ id: "nt2", type: "follow/you", title: "开始关注你了", time: Math.floor(Date.now() / 1e3), userId: "l1u", nickname: "小L1", text: "" }]
  };
  try {
    await prepare(settingsFor(P));
    pausedByUser();
    let res = await send({ type: "syncModule", module: "like" });
    assert.equal(res.ok, true, res.error);
    await waitFor(async () => (await status()).modules.like.state === "idle" && sim.visits.includes("notice:connections"), 2e4, "同步点赞做完");
    const e = await send({ type: "listEngagements" });
    const item = e.items.find((x) => x.userId === "l1u" && x.type === "like");
    assert.deepEqual(item.responses.map((x) => x.kind), ["赞了我们的帖子", "关注了我们"]);
    assert.ok((await status()).modules.like.lastAt > 0);
    sim.visits = [];
    res = await send({ type: "syncModule", module: "comment" });
    assert.equal(res.ok, true, res.error);
    await waitFor(async () => (await status()).modules.comment.state === "idle" && sim.visits.length > 0, 2e4, "同步评论做完");
    await settle();
    assert.deepEqual(sim.visits, ["notice:mentions"], "只看了「评论和@」");
  } finally {
    sim.notices = {};
  }
});
test("[私信列表] 只列联系过的人；有新消息的排前面，再按最近一条", async () => {
  const P = "pc1";
  await seed({ userId: "c1old", nickname: "老", positionId: P, status: "chatting", greetedAt: T - 5e3, chatUrl: chatUrlOf("c1old") });
  await db.add("messages", { userId: "c1old", direction: "in", text: "旧消息", at: T + 1e3, sendState: "received" });
  await seed({ userId: "c1new", nickname: "新", positionId: P, status: "greeted", greetedAt: T - 9e3, chatUrl: chatUrlOf("c1new"), needsCheck: true, inboxPreview: { text: "在的", timeText: "刚刚", at: T + 50, mine: false } });
  await seed({ userId: "c1none", nickname: "没联系", positionId: P, status: "qualified" });
  await prepare(settingsFor(P));
  const { items } = await send({ type: "listChats", q: "" });
  const mine = items.filter((x) => ["c1old", "c1new", "c1none"].includes(x.userId)).map((x) => x.userId);
  assert.deepEqual(mine, ["c1new", "c1old"]);
  const old = items.find((x) => x.userId === "c1old");
  assert.equal(old.lastText, "旧消息");
  assert.equal(old.lastDir, "in");
});
test("[头像] 看私信列表时记下他的头像（只认 xhscdn.com 的地址）；不改「更新时间」，名单顺序不会被打乱", async () => {
  const P = "pa1";
  const AVA = "https://sns-avatar-qc.xhscdn.com/avatar/1040g2jo3242shbqiga005qjgdj9ks301nvs1heg?imageView2/2/w/120/format/jpg";
  await seed({ userId: "a1u", nickname: "小A1", positionId: P, status: "greeted", greetedAt: T, chatUrl: chatUrlOf("a1u"), lastConvSig: "你好|刚刚|" });
  await db.add("messages", { userId: "a1u", direction: "out", text: "你好", at: T, by: "ai", sendState: "sent", kind: "greet", remoteId: "a1u.1" });
  await seed({ userId: "a1bad", nickname: "小A1坏", positionId: P, status: "greeted", greetedAt: T, chatUrl: chatUrlOf("a1bad"), lastConvSig: "你好|刚刚|" });
  await db.add("messages", { userId: "a1bad", direction: "out", text: "你好", at: T, by: "ai", sendState: "sent", kind: "greet", remoteId: "a1bad.1" });
  sim.chats.a1u = [{ remoteId: "a1u.1", direction: "out", text: "你好" }];
  sim.chats.a1bad = [{ remoteId: "a1bad.1", direction: "out", text: "你好" }];
  sim.avatars = { a1u: AVA, a1bad: "https://evil.example.com/a.jpg" };
  try {
    await prepare(settingsFor(P));
    pausedByUser();
    await send({ type: "syncModule", module: "chat" });
    await waitFor(async () => sim.visits.includes("inbox") && (await status()).modules.chat.state === "idle", 2e4, "看完私信列表");
    await settle();
  } finally {
    sim.avatars = {};
  }
  const a = (await getC("a1u")).candidate;
  assert.equal(a.avatar, AVA);
  assert.equal(a.updatedAt, T, "只换头像，不改更新时间");
  const bad = (await getC("a1bad")).candidate;
  assert.equal(bad.avatar, void 0, "不是小红书图片服务器的地址不记");
  const { items } = await send({ type: "listChats" });
  assert.equal(items.find((x) => x.userId === "a1u").avatar, AVA, "私信列表也带上头像");
});
