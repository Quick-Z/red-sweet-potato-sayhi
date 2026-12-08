import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
const noAt = (x) => {
  const { at, ...rest } = x || {};
  return rest;
};
const realNow = Date.now;
let clock = { real: realNow(), fake: realNow(), speed: 60 };
Date.now = () => clock.fake + (realNow() - clock.real) * clock.speed;
const setSpeed = (speed) => {
  clock = { real: realNow(), fake: Date.now(), speed };
};
const store = {};
const ME = "me0000000000000000000000";
const sim = { visits: [], chats: {}, list: {} };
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
const feishu = { messages: [] };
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
  console.log("candidates", JSON.stringify(items.map((c) => [c.userId, c.status, c.needsCheck, c.inboxPreview])));
  console.log("visits", JSON.stringify(sim.visits));
  console.log("log", JSON.stringify(log.items.slice(0, 10).map((a) => [a.type, a.target, a.result, a.detail])));
  throw new Error("等待超时：" + what);
}
const bg = await import("../extension/background.js");
const { db } = await import("../extension/lib/db.js");
const status = () => send({ type: "status" });
const statusFresh = async () => {
  await sleep(200);
  return status();
};
const getC = async (userId) => (await send({ type: "getCandidate", userId })).candidate;
const newMsgList = async () => (await send({ type: "listCandidates", newMessage: true })).items;
const logs = async () => (await send({ type: "log", limit: 1e3 })).items;
const inboxLogs = async () => (await logs()).filter((a) => a.type === "inbox" && a.target === "私信列表");
const logCount = async (type, target) => (await logs()).filter((a) => a.type === type && a.target === target).length;
const visitsOf = (uid) => sim.visits.filter((v) => v.endsWith(":" + uid));
const T = Date.now() - 36e5;
const chatUrlOf = (uid) => `https://www.xiaohongshu.com/chat?openUid=${uid}`;
const GREET = "你好呀，看到你分享的软装作品很有感觉";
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
async function inboxThenPause(settings) {
  const before = (await inboxLogs()).length;
  await startRun(settings, { lastInboxAt: 0 });
  await waitFor(async () => (await inboxLogs()).length > before && !(await status()).runner.pumping, 2e4, "看完私信列表，停在页面操作间隔里");
  const r = await send({ type: "pause" });
  assert.equal(r.error, void 0, r.error);
  assert.deepEqual(sim.visits, ["inbox"], "前提：只看了私信列表，还没打开任何会话");
  return (await inboxLogs())[0];
}
const PEER = "某用户";
async function seedShinee(U, P) {
  await seedGreeted(U, PEER, P);
  sim.chats[U].push({ remoteId: U + ".2", direction: "in", text: "在的" });
  sim.list = { [U]: { name: PEER, summary: "在的", timeText: "11-27", unread: "1" } };
}
test("[新消息 1] 回归：他回了「在的」，插件看完私信列表、打开会话之前就暂停 → 控制台能看到他和这句话", async () => {
  const P = "pn1";
  const U = "n1Shinee";
  const QUIET = "n1Quiet";
  await seedShinee(U, P);
  await seedGreeted(QUIET, "小静", P);
  sim.list[QUIET] = { name: "小静", summary: GREET, timeText: "11-25", unread: "" };
  try {
    const inbox = await inboxThenPause(settingsFor(P));
    assert.deepEqual(visitsOf(U), [], "没打开他的会话");
    const c = await getC(U);
    assert.equal(c.needsCheck, true);
    assert.equal(c.status, "greeted", "还没打开会话核对，状态不变");
    assert.ok(c.inboxPreview, "记下了私信列表上的最新一条");
    assert.equal(c.inboxPreview.mine, false, "不是插件自己发的那句");
    assert.equal(c.inboxPreview.text, "在的");
    assert.equal(c.inboxPreview.timeText, "11-27");
    assert.ok(c.inboxPreview.at > 0);
    assert.ok(!c.lastInboundText, "会话还没打开，「最近一条回复」还没写");
    const quiet = await getC(QUIET);
    assert.ok(!quiet.needsCheck && !quiet.inboxPreview, "对照：列表上没变化的人不记");
    const st = await status();
    assert.equal(st.runner.paused, true, "前提：已经暂停");
    const mine = st.newMessages.filter((x) => x.userId === U);
    assert.deepEqual(mine.map(noAt), [{ userId: U, nickname: PEER, text: "在的", timeText: "11-27" }], JSON.stringify(st.newMessages));
    assert.ok(!st.newMessages.some((x) => x.userId === QUIET), "对照：没变化的人不在 newMessages");
    const list = await newMsgList();
    assert.ok(list.some((x) => x.userId === U), "「有新消息」里有他");
    assert.ok(!list.some((x) => x.userId === QUIET), "「有新消息」里没有没变化的人");
    assert.match(inbox.detail, /新消息/, inbox.detail);
    assert.ok(inbox.detail.includes(`${PEER}：在的`), inbox.detail);
    assert.ok(!inbox.detail.includes("小静"), inbox.detail);
  } finally {
    await stopRun();
  }
});
test("[新消息 1] 看完私信列表马上清掉状态缓存：暂停后第一次要状态就有新消息，不用等 5 秒", async () => {
  const P = "pn1c";
  const U = "n1cShinee";
  await seedShinee(U, P);
  setSpeed(0.1);
  try {
    const before = await status();
    const filledAt = Date.now();
    assert.ok(!before.newMessages.some((x) => x.userId === U), "前提：看列表之前 newMessages 里没有他");
    await inboxThenPause(settingsFor(P));
    const st = await status();
    assert.ok(Date.now() - filledAt < 5e3, `前提：假时钟上缓存还没过期（过了 ${Date.now() - filledAt} 毫秒）`);
    assert.deepEqual(
      st.newMessages.filter((x) => x.userId === U).map(noAt),
      [{ userId: U, nickname: PEER, text: "在的", timeText: "11-27" }],
      "看完列表就清了缓存：" + JSON.stringify(st.newMessages)
    );
  } finally {
    setSpeed(60);
    await stopRun();
  }
});
test("[新消息 2] 继续运行后插件打开他的会话：新消息提示清掉，记下「在的」，转成聊天中并排好回复时间", async () => {
  const P = "pn2";
  const U = "n2Shinee";
  await seedShinee(U, P);
  const settings = settingsFor(P);
  try {
    await inboxThenPause(settings);
    assert.ok((await status()).newMessages.some((x) => x.userId === U), "前提：暂停时 newMessages 里有他");
  } finally {
    await stopRun();
  }
  const before = await logCount("chat", PEER);
  const t = Date.now();
  try {
    await startRun(settings);
    await waitFor(async () => await logCount("chat", PEER) > before && !(await status()).runner.pumping, 2e4, "打开他的会话核对完");
    assert.deepEqual(visitsOf(U), ["chat:" + U], "打开了他的会话，没发消息：" + JSON.stringify(sim.visits));
    const c = await getC(U);
    assert.equal(c.inboxPreview, null, "打开会话读完，列表上的那条预览清掉");
    assert.equal(c.needsCheck, false);
    assert.equal(c.lastInboundText, "在的");
    assert.equal(c.status, "chatting");
    assert.ok(c.replyDueAt >= t + 590 * 6e4, `排了回复时间（回复延迟 600 分钟）：${(c.replyDueAt - t) / 6e4} 分钟后`);
    const r = await send({ type: "getCandidate", userId: U });
    assert.deepEqual(r.messages.filter((m) => m.direction === "in").map((m) => m.text), ["在的"], "他的那句记进了消息");
    const st = await statusFresh();
    assert.ok(!st.newMessages.some((x) => x.userId === U), "newMessages 里没有他了：" + JSON.stringify(st.newMessages));
    assert.ok(!(await newMsgList()).some((x) => x.userId === U), "「有新消息」里也没有他了");
  } finally {
    await stopRun();
  }
});
test("[新消息 3] 列表摘要就是插件发的开场白（只是时间文字变了）：记成自己发的，不算新消息", async () => {
  const P = "pn3";
  const U = "n3Same", NICK = "小同";
  await seedGreeted(U, NICK, P);
  sim.list = { [U]: { name: NICK, summary: GREET, timeText: "11-26", unread: "" } };
  try {
    const inbox = await inboxThenPause(settingsFor(P));
    const c = await getC(U);
    assert.equal(c.needsCheck, true, "前提：插件发现这一行有变化");
    assert.ok(c.inboxPreview, "记下了列表上的最新一条");
    assert.equal(c.inboxPreview.mine, true, "是插件自己发的那句");
    assert.equal(c.inboxPreview.text, GREET);
    assert.equal(c.inboxPreview.timeText, "11-26");
    const st = await statusFresh();
    assert.ok(!st.newMessages.some((x) => x.userId === U), "不进 newMessages：" + JSON.stringify(st.newMessages));
    assert.ok(!(await newMsgList()).some((x) => x.userId === U), "「有新消息」里没有他");
    assert.ok(!inbox.detail.includes(NICK), "运行记录里不当成新消息：" + inbox.detail);
  } finally {
    await stopRun();
  }
});
test("[新消息 4] 列表摘要被截断（插件发的长句的前缀 +「…」/「...」）：也记成自己发的，不算新消息", async () => {
  const P = "pn4";
  const LONG = "你好，看到你分享的软装搭配作品很有质感，我们这边在找长期合作的室内设计师，方便的话可以聊聊吗？";
  const cases = [
    { U: "n4Ellipsis", NICK: "小截", summary: LONG.slice(0, 18) + "…" },
    { U: "n4Dots", NICK: "小点", summary: LONG.slice(0, 15) + "..." }
  ];
  sim.list = {};
  for (const { U, NICK, summary } of cases) {
    await seedGreeted(U, NICK, P, { greeting: LONG });
    sim.list[U] = { name: NICK, summary, timeText: "11-26", unread: "" };
  }
  try {
    const inbox = await inboxThenPause(settingsFor(P));
    const st = await statusFresh();
    const list = await newMsgList();
    for (const { U, NICK, summary } of cases) {
      const c = await getC(U);
      assert.equal(c.needsCheck, true, `${NICK}：前提：插件发现这一行有变化`);
      assert.ok(c.inboxPreview, `${NICK}：记下了列表上的最新一条`);
      assert.equal(c.inboxPreview.mine, true, `${NICK}：截断的摘要「${summary}」按前缀认出是插件自己发的`);
      assert.equal(c.inboxPreview.text, summary);
      assert.ok(!st.newMessages.some((x) => x.userId === U), `${NICK}：不进 newMessages`);
      assert.ok(!list.some((x) => x.userId === U), `${NICK}：「有新消息」里没有他`);
      assert.ok(!inbox.detail.includes(NICK), `${NICK}：运行记录里不当成新消息：` + inbox.detail);
    }
  } finally {
    await stopRun();
  }
});
test("[新消息 4] inboxPreview()：完全相同、截断（…/...）、空白不同都算自己发的；对方的话、没发出去的不算", () => {
  const out = (text, sendState = "sent", at = 3) => ({ direction: "out", text, sendState, at });
  const LONG = "你好，看到你分享的软装搭配作品很有质感，我们这边在找长期合作的室内设计师";
  const msgs = [out("你好呀", "sent", 1), { direction: "in", text: "在的", sendState: "received", at: 2 }, out(LONG)];
  const p = (summary, m = msgs) => bg.inboxPreview({ summary, timeText: "11-26" }, m);
  assert.equal(p(LONG).mine, true, "完全相同");
  assert.equal(p(LONG.slice(0, 16) + "…").mine, true, "截断 + …");
  assert.equal(p(LONG.slice(0, 16) + "...").mine, true, "截断 + ...");
  assert.equal(p(" " + LONG.slice(0, 6) + "\n" + LONG.slice(6, 18) + "…").mine, true, "空白、换行不同");
  assert.equal(p("在的").mine, false, "对方说的话");
  assert.equal(p("好的，可以聊聊").mine, false, "对方说的话（插件没发过）");
  assert.equal(p(LONG, [out(LONG, "failed")]).mine, false, "没发出去（failed）的那句不算插件发的");
  assert.equal(p("").mine, false, "空摘要");
  const r = p("在的");
  assert.equal(r.text, "在的");
  assert.equal(r.timeText, "11-26");
  assert.ok(r.at > 0);
  const greet2 = [out("你好呀，看到你分享的软装作品很有感觉", "sent", 1), out("好的，那我把详细情况发你看看，方便的话加个时间聊", "sent", 2)];
  for (const short of ["你好", "好的", "好...", "好的...", "你好呀"]) assert.equal(p(short, greet2).mine, false, `对方回「${short}」`);
  assert.equal(bg.inboxPreview({ summary: "好的，那我把详细情况发你看看，方便的话加个时间聊", timeText: "11-26", unread: "1" }, greet2).mine, false, "有未读角标");
  assert.equal(p("你好呀", [out("你好呀", "sent", 1), { direction: "in", text: "嗯", sendState: "received", at: 2 }]).mine, false, "最后一条是对方的");
  for (const sys of ["你们已相互关注😉", "对方关注或回复你之前，24小时内最多只能发1条文字消息"]) {
    const x = p(sys);
    assert.equal(x.mine, true, `系统提示「${sys}」不算新消息`);
    assert.equal(x.system, true);
  }
});
test("[新消息 5] 私信列表看到新消息后点了「我来接手」：不再出现在 newMessages 里", async () => {
  const P = "pn5a";
  const U = "n5Took", NICK = "小接";
  await seedGreeted(U, NICK, P);
  sim.chats[U].push({ remoteId: U + ".2", direction: "in", text: "可以聊聊" });
  sim.list = { [U]: { name: NICK, summary: "可以聊聊", timeText: "11-27", unread: "1" } };
  try {
    await inboxThenPause(settingsFor(P));
    assert.ok((await status()).newMessages.some((x) => x.userId === U), "前提：接手前 newMessages 里有他");
    const took = await send({ type: "takeOver", userId: U });
    assert.equal(took.error, void 0, took.error);
    assert.equal((await getC(U)).status, "human_took_over");
    const st = await statusFresh();
    assert.ok(!st.newMessages.some((x) => x.userId === U), "接手以后不在 newMessages：" + JSON.stringify(st.newMessages));
    assert.ok(!(await newMsgList()).some((x) => x.userId === U), "接手以后不在「有新消息」里");
  } finally {
    await stopRun();
  }
});
test("[新消息 5] 状态不是 greeted / no_reply / chatting 的人（人工接手、需人工、有意向……），即使留着新消息预览也不算", async () => {
  const P = "pn5b";
  const preview = { text: "在的", timeText: "11-27", at: T, mine: false };
  const seed = (userId, status2, extra = {}) => db.put("candidates", {
    userId,
    nickname: userId,
    positionId: P,
    status: status2,
    greetedAt: T,
    chatUrl: chatUrlOf(userId),
    needsCheck: true,
    inboxPreview: preview,
    createdAt: T,
    updatedAt: T,
    statusAt: T,
    ...extra
  });
  const OUT = { human_took_over: "n5bTook", needs_human: "n5bHuman", interested: "n5bInterested", not_interested: "n5bNot", do_not_contact: "n5bDnc" };
  const IN = { greeted: "n5bGreeted", no_reply: "n5bNoReply", chatting: "n5bChatting" };
  for (const [s, uid] of Object.entries(OUT)) await seed(uid, s, s === "human_took_over" ? { handledAt: T } : {});
  for (const [s, uid] of Object.entries(IN)) await seed(uid, s);
  await seed("n5bChecked", "chatting", { needsCheck: false });
  await seed("n5bMine", "greeted", { inboxPreview: { ...preview, mine: true } });
  await db.put("candidates", { userId: "n5bOff", nickname: "n5bOff", positionId: "pn5bOff", status: "greeted", greetedAt: T, needsCheck: true, inboxPreview: preview, createdAt: T, updatedAt: T, statusAt: T });
  const base = settingsFor(P);
  await send({ type: "saveSettings", settings: { ...base, positions: [...base.positions, { id: "pn5bOff", prompt: "停用的需求", keywords: ["x"], enabled: false, target: 0 }] } });
  const st = await statusFresh();
  const ids = new Set(st.newMessages.map((x) => x.userId));
  const list = new Set((await newMsgList()).map((x) => x.userId));
  for (const [s, uid] of Object.entries(OUT)) {
    assert.ok(!ids.has(uid), `${s}：不在 newMessages`);
    assert.ok(!list.has(uid), `${s}：不在「有新消息」里`);
  }
  for (const [s, uid] of Object.entries(IN)) {
    assert.ok(ids.has(uid), `${s}：在 newMessages（对照，证明不是全都过滤掉了）`);
    assert.ok(list.has(uid), `${s}：在「有新消息」里`);
  }
  assert.deepEqual(noAt(st.newMessages.find((x) => x.userId === IN.chatting)), { userId: IN.chatting, nickname: IN.chatting, text: "在的", timeText: "11-27" });
  for (const uid of ["n5bChecked", "n5bMine", "n5bOff"]) {
    assert.ok(!ids.has(uid) && !list.has(uid), `${uid}：不算新消息`);
  }
});
