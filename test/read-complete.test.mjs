import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
const realNow = Date.now;
const clock = { real: realNow(), fake: realNow(), speed: 60 };
Date.now = () => clock.fake + (realNow() - clock.real) * clock.speed;
const store = {};
const ME = "me0000000000000000000000";
const sim = { visits: [], chats: {}, reads: {}, list: {} };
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
      const items = Object.entries(sim.list).map(([uid, row]) => ({
        userId: uid,
        kind: "c2c",
        name: row.name || uid,
        summary: row.summary,
        timeText: row.timeText,
        unread: row.unread || ""
      }));
      return { ok: true, items };
    }
    case "pageReadChat": {
      const uid = args[0] || chatKey(tab.url);
      sim.visits.push("chat:" + uid);
      const queued = (sim.reads[uid] || []).shift();
      return { ok: true, ready: true, userId: uid, messages: structuredClone(queued || sim.chats[uid] || []), hint: "", canSend: true };
    }
    case "pageSendChat": {
      const uid = chatKey(tab.url);
      sim.visits.push("send:" + uid);
      (sim.chats[uid] = sim.chats[uid] || []).push({ remoteId: `${uid}.out${sim.visits.length}`, direction: "out", text: args[0] });
      return { ok: true, sent: true };
    }
    case "pageLikeNote":
      sim.visits.push("like:" + args[0]);
      return { ok: true, clicked: true };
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
const ai = { calls: [] };
const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
const DEFAULT_OUT = {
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
    const kind = /第一条私信/.test(prompt) ? "opener" : /替用户回复/.test(prompt) ? "reply" : /生成 3/.test(prompt) ? "plan" : /挑出值得/.test(prompt) ? "prescreen" : "screen";
    ai.calls.push(nick ? `${kind}:${nick}` : kind);
    return json({ choices: [{ message: { content: JSON.stringify(DEFAULT_OUT[kind]()) } }] });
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
  notifications: {
    create: async (id, opts) => {
      notifications.push({ id, title: opts.title, message: opts.message });
      return id;
    },
    onClicked: { addListener() {
    } }
  },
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
  console.log("candidates", JSON.stringify(items.map((c) => [c.userId, c.status, c.needsCheck, c.readMisses, c.inboxPreview])));
  console.log("visits", JSON.stringify(sim.visits));
  console.log("log", JSON.stringify(log.items.slice(0, 10).map((a) => [a.type, a.target, a.result, a.detail])));
  throw new Error("等待超时：" + what);
}
await import("../extension/background.js");
const { db } = await import("../extension/lib/db.js");
const status = () => send({ type: "status" });
const statusFresh = async () => {
  await sleep(200);
  return status();
};
const getC = async (userId) => (await send({ type: "getCandidate", userId })).candidate;
const inboundOf = async (userId) => (await send({ type: "getCandidate", userId })).messages.filter((m) => m.direction === "in").map((m) => m.text);
const logs = async () => (await send({ type: "log", limit: 1e3 })).items;
const logsOf = async (type, target) => (await logs()).filter((a) => a.type === type && a.target === target);
const inboxLogs = () => logsOf("inbox", "私信列表");
const visitsOf = (uid) => sim.visits.filter((v) => v.endsWith(":" + uid));
const notesOf = (nick) => notifications.filter((n) => n.title.includes(nick));
const T = Date.now() - 36e5;
const chatUrlOf = (uid) => `https://www.xiaohongshu.com/chat?openUid=${uid}`;
const GREET = "你好呀，看到你分享的软装作品很有感觉";
const PEER = "某用户";
async function seedGreeted(userId, nickname, positionId, { greeting = GREET, ...extra } = {}) {
  await db.put("candidates", {
    userId,
    nickname,
    positionId,
    status: "greeted",
    greetedAt: T,
    chatUrl: chatUrlOf(userId),
    needsCheck: false,
    aiRounds: 0,
    lastConvSig: `${greeting}|11-25|`,
    createdAt: T,
    updatedAt: T,
    statusAt: T,
    ...extra
  });
  await db.add("messages", { userId, direction: "out", text: greeting, at: T, by: "ai", sendState: "sent", kind: "greet" });
  sim.chats[userId] = [{ remoteId: userId + ".1", direction: "out", text: greeting }];
}
const ALL_DAY = { start: "00:00", end: "00:00", browseOutside: true };
function settingsFor(posId) {
  return {
    mode: "auto",
    ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" } },
    feishu: {},
    local: { enabled: false },
    limits: { profilePerDay: 500, greetPerDay: 200, searchPerDay: 200, notePerDay: 500 },
    search: { minPool: 5, prescreen: false, readSourceNote: false, researchHours: 12, maxBacklog: 100 },
    pace: { restEvery: 0, opDelayMin: 600, opDelayMax: 600 },
    replyDelay: { min: 600, max: 600 },
    maxAiRounds: 10,
    inboxCheck: { start: "00:00", end: "00:00", min: 120, max: 120 },
    workHours: ALL_DAY,
    positions: [{ id: posId, prompt: "找设计师，打个招呼", keywords: ["关键词" + posId], enabled: true, target: 0 }]
  };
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
  await waitFor(async () => !(await status()).runner.pumping, 2e4, "主循环停下");
}
async function oneStep(settings, runnerPatch, done, what) {
  try {
    await startRun(settings, runnerPatch);
    await waitFor(async () => await done() && !(await status()).runner.pumping, 2e4, what);
  } finally {
    await stopRun();
  }
}
async function inboxOnce(settings) {
  const before = (await inboxLogs()).length;
  await oneStep(settings, { lastInboxAt: 0 }, async () => (await inboxLogs()).length > before, "看完私信列表");
  assert.deepEqual(sim.visits, ["inbox"], "只看了私信列表，没打开会话");
  return (await inboxLogs())[0];
}
async function chatOnce(settings, uid, nick) {
  const before = (await logsOf("chat", nick)).length;
  await oneStep(settings, {}, async () => (await logsOf("chat", nick)).length > before, `打开 ${nick} 的会话`);
  assert.deepEqual(sim.visits, ["chat:" + uid], `只打开了 ${nick} 的会话一次，没发消息：` + JSON.stringify(sim.visits));
  return (await logsOf("chat", nick)).slice(0, (await logsOf("chat", nick)).length - before).reverse();
}
async function seedShinee(U, P, extra = {}) {
  await seedGreeted(U, PEER, P, { greeting: "你好", ...extra });
  sim.chats[U].push({ remoteId: U + ".2", direction: "in", text: "在的" });
  sim.list = { [U]: { name: PEER, summary: "在的", timeText: "11月27日", unread: "1" } };
}
test("[读全 1] 回归：第一次打开会话只读到我方「你好」→ 不清提醒、readMisses=1、记 incomplete；第二次读全 → 记下「在的」、转聊天中", async () => {
  const P = "prc1";
  const U = "rc1Shinee";
  await seedShinee(U, P);
  sim.reads[U] = [[{ remoteId: U + ".1", direction: "out", text: "你好" }]];
  const settings = settingsFor(P);
  await inboxOnce(settings);
  let c = await getC(U);
  assert.equal(c.needsCheck, true, "前提：看私信列表发现他有变化");
  assert.equal(c.inboxPreview && c.inboxPreview.text, "在的", "前提：记下了列表上的「在的」");
  const first = await chatOnce(settings, U, PEER);
  assert.deepEqual(first.map((a) => a.result), ["incomplete"], "运行记录：没读全（不是「读完了」）：" + JSON.stringify(first));
  assert.match(first[0].detail, /在的/);
  assert.match(first[0].detail, /第 1 次/);
  c = await getC(U);
  assert.equal(c.needsCheck, true, "提醒没清掉，下次还会去看");
  assert.ok(c.inboxPreview, "列表上的那条预览没清掉");
  assert.equal(c.inboxPreview.text, "在的");
  assert.equal(c.inboxPreview.mine, false);
  assert.equal(c.readMisses, 1);
  assert.equal(c.status, "greeted", "状态不变");
  assert.ok(!c.lastInboundText, "没读到，不写「最近一条回复」");
  assert.deepEqual(await inboundOf(U), [], "没记下任何对方的消息");
  assert.deepEqual(notesOf(PEER), [], "第一次没读到不转人工、不发通知");
  assert.ok((await statusFresh()).newMessages.some((x) => x.userId === U && x.text === "在的"), "控制台「有新消息」里还有他");
  assert.ok(!(await logsOf("page", `${PEER} 的私信窗口`)).length, "不算页面加载失败");
  const second = await chatOnce(settings, U, PEER);
  assert.deepEqual(second.map((a) => a.result), ["ok"], JSON.stringify(second));
  c = await getC(U);
  assert.deepEqual(await inboundOf(U), ["在的"], "记下了他的「在的」");
  assert.equal(c.status, "chatting");
  assert.equal(c.lastInboundText, "在的");
  assert.equal(c.needsCheck, false);
  assert.equal(c.inboxPreview, null, "读到了，预览清掉");
  assert.equal(c.readMisses, 0, "读到了，readMisses 清零");
  assert.ok(c.replyDueAt > Date.now(), "排好了回复时间");
  assert.deepEqual(notesOf(PEER), [], "没转人工");
  assert.ok(!(await statusFresh()).newMessages.some((x) => x.userId === U), "「有新消息」里没有他了");
  assert.deepEqual(ai.calls, [], "测试期间没让 AI 写东西");
});
test("[读全 2] 两次打开会话都没读到列表上的「在的」→ 需人工（原因含「两次都没读到」）、发系统通知、不再自动看", async () => {
  const P = "prc2";
  const U = "rc2Img", NICK = "小图";
  const QUIET = "rc2Quiet";
  await seedGreeted(U, NICK, P, { greeting: "你好" });
  sim.list = { [U]: { name: NICK, summary: "在的", timeText: "11月27日", unread: "1" } };
  await seedGreeted(QUIET, "小静", P);
  sim.list[QUIET] = { name: "小静", summary: GREET, timeText: "11-25", unread: "" };
  const settings = settingsFor(P);
  await inboxOnce(settings);
  assert.equal((await getC(U)).needsCheck, true, "前提：看私信列表发现他有变化");
  const first = await chatOnce(settings, U, NICK);
  assert.deepEqual(first.map((a) => a.result), ["incomplete"]);
  let c = await getC(U);
  assert.equal(c.readMisses, 1);
  assert.equal(c.status, "greeted");
  assert.deepEqual(notesOf(NICK), [], "第一次没读到不发通知");
  const before = (await logsOf("manual", NICK)).length;
  const second = await chatOnce(settings, U, NICK);
  assert.deepEqual(second.map((a) => a.result), ["incomplete"]);
  assert.match(second[0].detail, /第 2 次/);
  c = await getC(U);
  assert.equal(c.status, "needs_human");
  assert.match(c.handoffReason, /两次都没读到/);
  assert.match(c.handoffReason, /在的/, "原因里写了列表上看到的那句");
  assert.equal(c.needsCheck, false);
  assert.equal(c.inboxPreview, null);
  assert.equal(c.readMisses, 0);
  assert.deepEqual(await inboundOf(U), []);
  const manual = (await logsOf("manual", NICK)).slice(0, (await logsOf("manual", NICK)).length - before);
  assert.deepEqual(manual.map((a) => a.result), ["needs_human"], JSON.stringify(manual));
  const notes = notesOf(NICK);
  assert.equal(notes.length, 1, "发了一条系统通知：" + JSON.stringify(notifications));
  assert.match(notes[0].title, /需要人工/);
  assert.match(notes[0].message, /两次都没读到/);
  await inboxOnce(settings);
  c = await getC(U);
  assert.equal(c.needsCheck, false, "看私信列表不会再标他");
  assert.equal(c.status, "needs_human");
  await oneStep(settings, {}, async () => sim.visits.length > 0, "下一个页面操作");
  assert.deepEqual(visitsOf(U), [], "没再打开他的会话：" + JSON.stringify(sim.visits));
  assert.ok(!sim.visits.some((v) => v.startsWith("chat:")), "插件去做别的事了（实测是搜索）：" + JSON.stringify(sim.visits));
  assert.equal(notesOf(NICK).length, 1, "没有重复通知");
});
test("[读全 3] 自愈：Shinee 的现状（摘要还是「在的」、提醒已清、本地只有我方「你好」）→ 看一次私信列表就重新标上，之后读到「在的」", async () => {
  const P = "prc3";
  const SIG = "在的|11月27日|";
  const U = "rc3Shinee";
  await seedShinee(U, P, { lastConvSig: SIG, needsCheck: false, inboxPreview: null, lastCheckAt: T });
  sim.list[U].unread = "";
  const SEEN = "rc3Seen";
  await seedGreeted(SEEN, "小见", P, { greeting: "你好", status: "chatting", lastConvSig: SIG, lastInboundText: "在的" });
  await db.add("messages", { userId: SEEN, direction: "in", text: "在的", at: T + 1e3, remoteId: SEEN + ".2", by: "unknown", sendState: "received" });
  sim.list[SEEN] = { name: "小见", summary: "在的", timeText: "11月27日", unread: "" };
  const MISS2 = "rc3Miss2";
  await seedGreeted(MISS2, "小二", P, { greeting: "你好", lastConvSig: SIG, readMisses: 2 });
  sim.list[MISS2] = { name: "小二", summary: "在的", timeText: "11月27日", unread: "" };
  const MINE = "rc3Mine";
  await seedGreeted(MINE, "小我", P);
  sim.list[MINE] = { name: "小我", summary: GREET, timeText: "11-25", unread: "" };
  const SYS = "rc3Sys";
  await seedGreeted(SYS, "小系", P, { lastConvSig: "你们已相互关注😉|11-26|" });
  sim.list[SYS] = { name: "小系", summary: "你们已相互关注😉", timeText: "11-26", unread: "" };
  const settings = settingsFor(P);
  const inbox = await inboxOnce(settings);
  const c = await getC(U);
  assert.equal(c.needsCheck, true, "把漏读的他找回来了");
  assert.ok(c.inboxPreview, "记下了列表上的最新一条");
  assert.equal(c.inboxPreview.text, "在的");
  assert.equal(c.inboxPreview.mine, false);
  assert.equal(c.lastConvSig, SIG, "列表签名没变");
  assert.match(inbox.detail, /1 个有变化/, inbox.detail);
  assert.ok(inbox.detail.includes(`${PEER}：在的`), inbox.detail);
  for (const [uid, why] of [[SEEN, "本地最后一条已经是对方的「在的」"], [MISS2, "readMisses≥2"], [MINE, "摘要是插件自己发的那句"], [SYS, "摘要是系统提示"]]) {
    const x = await getC(uid);
    assert.equal(x.needsCheck, false, `${why}：不触发`);
    assert.ok(!x.inboxPreview, `${why}：不记预览`);
  }
  assert.ok((await statusFresh()).newMessages.some((x) => x.userId === U && x.text === "在的"), "控制台「有新消息」里有他");
  const chat = await chatOnce(settings, U, PEER);
  assert.deepEqual(chat.map((a) => a.result), ["ok"]);
  const after = await getC(U);
  assert.deepEqual(await inboundOf(U), ["在的"]);
  assert.equal(after.status, "chatting");
  assert.equal(after.lastInboundText, "在的");
  assert.equal(after.needsCheck, false);
  assert.equal(after.inboxPreview, null);
  const again = await inboxOnce(settings);
  assert.equal((await getC(U)).needsCheck, false, "找回来以后不再反复触发");
  assert.match(again.detail, /0 个有变化/, again.detail);
});
test("[读全 4] 你自己在手机上回了他：列表最新一条是你的话 → 记成你在跟进，不算「没读全」、不发「需要人工」", async () => {
  const P = "prc4";
  const U = "rc4Self", NICK = "小自己";
  await seedGreeted(U, NICK, P, { greeting: "你好" });
  sim.chats[U].push({ remoteId: U + ".2", direction: "in", text: "在的" }, { remoteId: U + ".3", direction: "out", text: "我是本人，想跟你聊聊" });
  sim.list = { [U]: { name: NICK, summary: "我是本人，想跟你聊聊", timeText: "11月30日", unread: "" } };
  const settings = settingsFor(P);
  await inboxOnce(settings);
  assert.equal((await getC(U)).needsCheck, true, "前提：列表上有变化");
  await oneStep(settings, {}, async () => (await getC(U)).status === "human_took_over", "记成你在跟进");
  const c = await getC(U);
  assert.match(c.handoffReason, /自己回复/);
  assert.ok(!(await logsOf("chat", NICK)).some((a) => a.result === "incomplete"), "不算「没读全」");
  assert.deepEqual(notesOf(NICK), [], "不发「需要人工」通知");
});
test("[读全 5] 到点回复时会话只读到半截（本地已记下的「在的」页面上没读到）→ 不回复、不清回复时间、记 incomplete；读全后照常", async () => {
  const P = "prc5";
  const U = "rc5Half", NICK = "小半截";
  const due = Date.now() - 1e3;
  await seedGreeted(U, NICK, P, { greeting: "你好", status: "chatting", replyDueAt: due, lastInboundAt: T, lastInboundText: "在的", lastConvSig: "在的|11月27日|" });
  await db.add("messages", { userId: U, direction: "in", text: "在的", at: T + 1, remoteId: U + ".2", by: "unknown", sendState: "received" });
  sim.chats[U].push({ remoteId: U + ".2", direction: "in", text: "在的" });
  sim.list = { [U]: { name: NICK, summary: "在的", timeText: "11月27日", unread: "" } };
  sim.reads[U] = [[{ remoteId: U + ".1", direction: "out", text: "你好" }]];
  ai.calls = [];
  await oneStep(settingsFor(P), {}, async () => (await logsOf("chat", NICK)).some((a) => a.result === "incomplete"), "记下没读全");
  const c = await getC(U);
  assert.equal(c.replyDueAt, due, "回复时间没被清掉（以前会被当成「最新一条是我方的，不用回」而清成 0）");
  assert.equal(c.readMisses, 1);
  assert.equal(c.status, "chatting");
  assert.deepEqual(ai.calls, [], "没让 AI 写回复");
  assert.ok(!sim.visits.some((v) => v.startsWith("send:")), "没发消息");
});
test("[读全 6] 他回的话和插件的开场白一模一样（都是「你好」），第一次只读到我方那句 → 也算没读全", async () => {
  const P = "prc6";
  const U = "rc6Same", NICK = "小同句";
  await seedGreeted(U, NICK, P, { greeting: "你好" });
  sim.chats[U].push({ remoteId: U + ".2", direction: "in", text: "你好" });
  sim.list = { [U]: { name: NICK, summary: "你好", timeText: "11月30日", unread: "1" } };
  sim.reads[U] = [[{ remoteId: U + ".1", direction: "out", text: "你好" }]];
  const settings = settingsFor(P);
  await inboxOnce(settings);
  const pv = (await getC(U)).inboxPreview;
  assert.equal(pv && pv.mine, false, "前提：带未读角标，认成对方的话");
  const first = await chatOnce(settings, U, NICK);
  assert.deepEqual(first.map((a) => a.result), ["incomplete"], "只读到我方的「你好」，不能当成已经读到对方的「你好」");
  const second = await chatOnce(settings, U, NICK);
  assert.deepEqual(second.map((a) => a.result), ["ok"]);
  assert.deepEqual(await inboundOf(U), ["你好"], "记下了他的「你好」");
});
