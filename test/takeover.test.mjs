import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
const realNow = Date.now;
const t0 = realNow();
Date.now = () => t0 + (realNow() - t0) * 60;
const store = {};
const ME = "me0000000000000000000000";
const sim = { visits: [], chats: {}, sendResult: {}, sendArgs: [], focused: false, onWindowsGet: null };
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
        unread: ""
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
const ai = { calls: [], hooks: {} };
const feishu = { messages: [] };
const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
const reply = (message, extra = {}) => ({ message, intent: "undecided", handoff: false, summary: "", nextStep: "", ...extra });
const DEFAULT_OUT = {
  opener: () => ({ message: "你好" }),
  reply: () => reply("在的"),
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
    const key = nick ? `${kind}:${nick}` : kind;
    ai.calls.push(key);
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
test("[接手 1] 回复任务排上以后、开始之前点了「我来接手」：不打开他的会话页，不让 AI 写，运行记录有 skip", async () => {
  const P = "pt1r";
  await seedChatting("t1Reply", "小T1", P);
  let took = null, visitsAtHook = null;
  sim.onWindowsGet = async () => {
    visitsAtHook = sim.visits.slice();
    took = await send({ type: "takeOver", userId: "t1Reply" });
  };
  try {
    await startRun(settingsFor(P));
    await waitFor(async () => await logCount("reply", "小T1") > 0, 2e4, "回复任务做完");
    await waitSettled("待命");
  } finally {
    sim.onWindowsGet = null;
    await stopRun();
  }
  assert.ok(took, "钩子执行了（任务排上以后点了接手）");
  assert.equal(took.error, void 0, took.error);
  assert.deepEqual(visitsAtHook, [], "点接手时还没开始任何页面操作");
  assert.deepEqual(visitsOf("t1Reply"), [], "没打开他的会话页：" + JSON.stringify(sim.visits));
  assert.ok(!ai.calls.includes("reply:小T1"), "没让 AI 写回复");
  const r = await getC("t1Reply");
  assert.equal(r.candidate.status, "human_took_over");
  assert.equal(r.candidate.handledAt, took.candidate.handledAt);
  assert.equal(r.candidate.replyDueAt, 0);
  assert.equal(outMsgs(r).length, 1, "只有原来的开场白");
  assert.ok(await hasLog("reply", "小T1", "skip", /接手.*不再打开他的会话/), "运行记录：已经由人工接手，不再打开他的会话");
});
test("[接手 1] 看会话任务（needsCheck）排上以后、开始之前点了「我来接手」：不打开他的会话页，运行记录有 skip", async () => {
  const P = "pt1c";
  await seedNeedsCheck("t1Chk", "小T1c", P);
  let took = null, visitsAtHook = null;
  sim.onWindowsGet = async () => {
    visitsAtHook = sim.visits.slice();
    took = await send({ type: "takeOver", userId: "t1Chk" });
  };
  try {
    await startRun(settingsFor(P));
    await waitFor(async () => await logCount("chat", "小T1c") > 0, 2e4, "看会话任务做完");
    await waitSettled("待命");
  } finally {
    sim.onWindowsGet = null;
    await stopRun();
  }
  assert.ok(took, "钩子执行了");
  assert.equal(took.error, void 0, took.error);
  assert.deepEqual(visitsAtHook, []);
  assert.deepEqual(visitsOf("t1Chk"), [], "没打开他的会话页：" + JSON.stringify(sim.visits));
  const c = (await getC("t1Chk")).candidate;
  assert.equal(c.status, "human_took_over");
  assert.equal(c.handledAt, took.candidate.handledAt);
  assert.equal(c.needsCheck, false);
  assert.ok(!c.lastCheckAt, "没有记「看过」");
  assert.ok(await hasLog("chat", "小T1c", "skip", /接手.*不再打开他的会话/));
});
test("[接手 2] AI 写回复期间点「暂停」：不发消息，运行记录有 skip", async () => {
  const P = "pt2p";
  await seedChatting("t2Pause", "小T2", P);
  let paused = null;
  ai.hooks["reply:小T2"] = async () => {
    paused = await send({ type: "pause" });
    return reply("在的，我们是做设计外包的");
  };
  try {
    await startRun(settingsFor(P));
    await waitFor(async () => await logCount("reply", "小T2") > 0, 2e4, "回复任务做完");
    await settle("暂停后主循环停下");
  } finally {
    delete ai.hooks["reply:小T2"];
    await stopRun();
  }
  assert.equal(paused && paused.error, void 0);
  assert.ok(ai.calls.includes("reply:小T2"), "前提：AI 写了回复");
  assert.ok(!sim.visits.includes("send:t2Pause"), "暂停了就不发：" + JSON.stringify(sim.visits));
  assert.ok(!sim.sendArgs.some((x) => x.uid === "t2Pause"), "连发送的页面脚本都没调");
  const r = await getC("t2Pause");
  assert.equal(outMsgs(r).length, 1, "只有原来的开场白，没有发送中的消息");
  assert.equal(r.candidate.status, "chatting");
  assert.equal(r.candidate.aiRounds, 0);
  assert.ok(await hasLog("reply", "小T2", "skip", /暂停/), "运行记录：插件已经暂停，这次不回复");
});
test("[接手 2] AI 写回复期间点「暂停」再马上「继续」（新主循环）：旧任务不发，同一个人只收到一条回复", async () => {
  const P = "pt2r";
  await seedChatting("t2Resume", "小T3", P);
  let n = 0;
  ai.hooks["reply:小T3"] = async () => {
    n++;
    if (n === 1) {
      await send({ type: "pause" });
      await send({ type: "start" });
      await waitFor(() => ai.calls.filter((x) => x === "reply:小T3").length >= 2, 2e4, "新主循环也让 AI 写了回复");
      return reply("旧任务写的回复");
    }
    return reply("新任务写的回复");
  };
  try {
    await startRun(settingsFor(P));
    await waitFor(async () => await logCount("reply", "小T3") >= 2, 2e4, "旧任务、新任务都做完");
    await waitSettled("待命");
  } finally {
    delete ai.hooks["reply:小T3"];
    await stopRun();
  }
  assert.equal(n, 2, "前提：AI 写了两次（旧任务一次、新任务一次）");
  assert.equal(sim.visits.filter((v) => v === "send:t2Resume").length, 1, "只发了一条：" + JSON.stringify(sim.visits));
  const r = await getC("t2Resume");
  const out = outMsgs(r);
  assert.deepEqual(out.map((m) => m.text), ["你好", "新任务写的回复"], "旧任务写的回复没发、也没记成发送中");
  assert.equal(out[1].sendState, "sent");
  assert.equal(r.candidate.aiRounds, 1);
  assert.equal(sim.sendArgs.filter((x) => x.uid === "t2Resume").length, 1);
  assert.equal(sim.sendArgs.find((x) => x.uid === "t2Resume").args[1], "t2Resume", "发送时把目标 userId 传给页面核对");
  assert.ok(await hasLog("reply", "小T3", "skip", /重新开始/), "运行记录：插件刚重新开始过，这次不回复");
});
test("[接手 3] 发送那一刻你正在用插件的标签页：不发，回复时间往后推，运行记录有 skip", async () => {
  const P = "pt3";
  await seedChatting("t3Using", "小T4", P);
  let skipAt = 0;
  ai.hooks["reply:小T4"] = async () => {
    sim.focused = true;
    skipAt = Date.now();
    return reply("在的，你方便的时候我们聊聊");
  };
  try {
    await startRun(settingsFor(P, { replyDelay: { min: 600, max: 600 } }));
    await waitFor(async () => await logCount("reply", "小T4") > 0, 2e4, "回复任务做完");
  } finally {
    delete ai.hooks["reply:小T4"];
    sim.focused = false;
    await stopRun();
  }
  assert.ok(ai.calls.includes("reply:小T4"), "前提：AI 写了回复");
  assert.ok(!sim.visits.includes("send:t3Using"), "不发：" + JSON.stringify(sim.visits));
  assert.ok(!sim.sendArgs.some((x) => x.uid === "t3Using"), "连发送的页面脚本都没调");
  const r = await getC("t3Using");
  assert.equal(outMsgs(r).length, 1, "只有原来的开场白");
  assert.equal(r.candidate.status, "chatting");
  assert.ok(r.candidate.replyDueAt >= skipAt + 590 * 6e4, `回复时间往后推了（按回复延迟 600 分钟）：${(r.candidate.replyDueAt - skipAt) / 6e4} 分钟`);
  assert.ok(await hasLog("reply", "小T4", "skip", /你正在用插件的小红书标签页/), "运行记录：你正在用插件的标签页，这次不回复");
});
test("[接手 3] tab 模式（ego 实际走这条）：窗口在前台但你在看别的标签页 → 照常发；你切到插件的标签页 → 不发", async () => {
  const P = "pt3t";
  const U = "t3Tab", NICK = "小T4t";
  await seedChatting(U, NICK, P);
  const settings = settingsFor(P, { replyDelay: { min: 600, max: 600 } });
  const worker = { id: nextTabId++, url: "https://www.xiaohongshu.com/explore", status: "complete", windowId: 1, active: false };
  tabs.set(worker.id, worker);
  store.runner = { ...store.runner || {}, workerTabId: worker.id, workerWindowId: 1, workerMode: "tab" };
  const cand = async () => (await getC(U)).candidate;
  try {
    ai.hooks["reply:" + NICK] = async () => {
      sim.focused = true;
      worker.active = false;
      return reply("在的，我们是做设计外包的");
    };
    try {
      await startRun(settings);
      await waitFor(async () => await logCount("reply", NICK) > 0, 2e4, "第 1 轮回复做完");
    } finally {
      await stopRun();
      sim.focused = false;
    }
    assert.ok(ai.calls.includes("reply:" + NICK), "前提：AI 写了回复");
    assert.ok(sim.visits.includes("send:" + U), "窗口在前台、插件的标签页没激活：照常发：" + JSON.stringify(sim.visits));
    let r = await getC(U);
    assert.deepEqual(outMsgs(r).map((m) => [m.text, m.sendState]), [["你好", "sent"], ["在的，我们是做设计外包的", "sent"]]);
    assert.equal(r.candidate.aiRounds, 1);
    assert.ok(!await hasLog("reply", NICK, "skip"), "没有 skip");
    sim.chats[U].push({ remoteId: U + ".in2", direction: "in", text: "具体是做什么的呢" });
    await db.update("candidates", U, (c) => ({ ...c, replyDueAt: 1 }));
    let skipAt = 0;
    ai.hooks["reply:" + NICK] = async () => {
      sim.focused = true;
      worker.active = true;
      skipAt = Date.now();
      return reply("主要是做品牌设计");
    };
    const before = await logCount("reply", NICK);
    try {
      await startRun(settings);
      await waitFor(async () => await logCount("reply", NICK) > before, 2e4, "第 2 轮回复做完");
    } finally {
      await stopRun();
      sim.focused = false;
      worker.active = false;
    }
    assert.equal(ai.calls.filter((x) => x === "reply:" + NICK).length, 2, "前提：AI 又写了一次");
    assert.ok(!sim.visits.includes("send:" + U), "你在用插件的标签页：不发：" + JSON.stringify(sim.visits));
    r = await getC(U);
    assert.equal(outMsgs(r).length, 2, "没有新的外发消息（也没有发送中的）");
    assert.equal(r.candidate.status, "chatting");
    assert.equal(r.candidate.aiRounds, 1);
    assert.ok((await cand()).replyDueAt >= skipAt + 590 * 6e4, "回复时间往后推了");
    assert.ok(await hasLog("reply", NICK, "skip", /你正在用插件的小红书标签页/));
  } finally {
    delete ai.hooks["reply:" + NICK];
    tabs.delete(worker.id);
    store.runner = { ...store.runner, workerTabId: null, workerWindowId: null, workerMode: null };
  }
});
test("[接手 4] 会话里出现不是插件发的消息：记成你已接手、不提醒、不进等你处理；之后不再打开他的会话", async () => {
  const P = "pt4";
  await seedNeedsCheck("t4Chk", "小T5", P, [
    { remoteId: "t4Chk.1", direction: "out", text: "你好" },
    { remoteId: "t4Chk.2", direction: "in", text: "你好呀" },
    { remoteId: "t4Chk.3", direction: "out", text: "我是本人，想和你聊聊" }
  ]);
  await seedChatting("t4Rep", "小T6", P);
  sim.chats.t4Rep.push({ remoteId: "t4Rep.3", direction: "out", text: "我是本人，你作品挺好的" }, { remoteId: "t4Rep.4", direction: "in", text: "谢谢" });
  await seedNeedsCheck("t4Other", "小T7", P, [{ remoteId: "t4Other.1", direction: "out", text: "你好" }]);
  await db.update("candidates", "t4Other", (c) => ({ ...c, needsCheck: false }));
  const waitingBefore = (await status()).waiting;
  const nBefore = notifications.length;
  const fBefore = feishu.messages.length;
  try {
    await startRun(settingsFor(P));
    await waitFor(async () => (await getC("t4Chk")).candidate.status !== "greeted" && (await getC("t4Rep")).candidate.status !== "chatting", 2e4, "两个人都处理完");
    await waitSettled("待命");
  } finally {
    await stopRun();
  }
  assert.ok(sim.visits.includes("chat:t4Chk") && sim.visits.includes("chat:t4Rep"), "前提：打开过两人的会话");
  for (const [uid, nick] of [["t4Chk", "小T5"], ["t4Rep", "小T6"]]) {
    const r = await getC(uid);
    const c = r.candidate;
    assert.equal(c.status, "human_took_over", uid);
    assert.ok(c.handledAt > 0, `${uid}：记了接手时间`);
    assert.match(c.handoffReason, /自己回复/, uid);
    assert.equal(c.needsCheck, false, uid);
    assert.equal(c.replyDueAt, 0, uid);
    assert.ok(!sim.visits.includes("send:" + uid), `${uid}：没发消息`);
    assert.equal(outMsgs(r).filter((m) => m.by === "ai").length, 1, `${uid}：只有原来的开场白`);
    assert.ok(!ai.calls.includes("reply:" + nick), `${uid}：没让 AI 写回复`);
    assert.ok(await hasLog("manual", nick, /^(?!needs_human$)/, /不是插件发的/), `${uid}：运行记录里记了（不是转需人工）：` + JSON.stringify((await logs()).filter((a) => a.target === nick)));
    assert.ok(!await hasLog("manual", nick, "needs_human"), `${uid}：没有转需人工`);
  }
  await sleep(500);
  const newN = notifications.slice(nBefore).filter((x) => /小T5|小T6/.test(x.title + x.message));
  assert.deepEqual(newN, [], "没有系统通知");
  const newF = feishu.messages.slice(fBefore).filter((m) => /小T5|小T6/.test(JSON.stringify(m)));
  assert.deepEqual(newF, [], "没有飞书通知");
  assert.equal((await status()).waiting, waitingBefore, "「等你处理」人数没增加");
  const w = await send({ type: "listCandidates", waiting: true });
  assert.ok(!w.items.some((c) => ["t4Chk", "t4Rep"].includes(c.userId)), "不在「等你处理」里");
  sim.chats.t4Chk.push({ remoteId: "t4Chk.4", direction: "in", text: "好的" });
  sim.chats.t4Rep.push({ remoteId: "t4Rep.5", direction: "in", text: "那我们什么时候聊" });
  try {
    await startRun(settingsFor(P), { lastInboxAt: 0 });
    await waitFor(() => sim.visits.includes("inbox"), 2e4, "看私信列表");
    await waitSettled("待命");
  } finally {
    await stopRun();
  }
  assert.deepEqual(visitsOf("t4Chk"), [], "不再打开小T5 的会话：" + JSON.stringify(sim.visits));
  assert.deepEqual(visitsOf("t4Rep"), [], "不再打开小T6 的会话");
  for (const uid of ["t4Chk", "t4Rep"]) {
    const c = (await getC(uid)).candidate;
    assert.equal(c.status, "human_took_over");
    assert.ok(!c.needsCheck, `${uid}：私信列表也不标记有变化`);
  }
});
test("[同步] 你在小红书官方后台自己发的话也会记进来，并按会话顺序排在对方那句话之前", async () => {
  const P = "ptr";
  const U = "tSyncOut", NICK = "小同";
  await seedChatting(U, NICK, P);
  sim.chats[U] = [
    { remoteId: U + ".1", direction: "out", text: "你好" },
    { remoteId: U + ".2", direction: "in", text: "你好，有什么事吗？" },
    { remoteId: U + ".3", direction: "out", text: "我在官方后台回你的这句" },
    { remoteId: U + ".4", direction: "in", text: "看到了" }
  ];
  try {
    await startRun(settingsFor(P));
    await waitFor(() => sim.visits.includes("chat:" + U), 2e4, "打开过他的会话");
    await waitSettled("待命");
  } finally {
    await stopRun();
  }
  const r = await getC(U);
  const texts = r.messages.map((m) => m.text);
  assert.ok(texts.includes("我在官方后台回你的这句"), "官方后台发的话同步进来了：" + JSON.stringify(texts));
  const row = r.messages.find((m) => m.text === "我在官方后台回你的这句");
  assert.equal(row.direction, "out");
  assert.equal(row.by, "human");
  assert.equal(row.kind, "manual");
  assert.equal(row.sendState, "sent");
  assert.equal(r.messages.filter((m) => m.text === "我在官方后台回你的这句").length, 1, "只记一条");
  assert.ok(texts.indexOf("我在官方后台回你的这句") < texts.indexOf("看到了"), "按会话顺序：自己的话在对方最后一句之前：" + JSON.stringify(texts));
  assert.equal(r.candidate.status, "human_took_over");
});
test("[接手 5] 页面说没法发（skip）：记成失败、不算今天的回复数、sendSkips 累加；成功一次清零；连续第 3 次转需人工", async () => {
  const P = "pt5";
  const U = "t5Skip", NICK = "小T8";
  await seedChatting(U, NICK, P);
  const SKIP = { ok: false, skip: true, reason: "当前打开的不是这个人的会话" };
  const settings = settingsFor(P, { replyDelay: { min: 600, max: 600 } });
  const makeDue = () => db.update("candidates", U, (c) => ({ ...c, replyDueAt: 1 }));
  const cand = async () => (await getC(U)).candidate;
  const runOnce = async (what) => {
    const before = await logCount("reply", NICK);
    const statusBefore = (await cand()).status;
    try {
      await startRun(settings);
      await waitFor(async () => await logCount("reply", NICK) > before || (await cand()).status !== statusBefore, 2e4, what);
    } finally {
      await stopRun();
    }
  };
  const failedReplies = async () => (await getC(U)).messages.filter((m) => m.direction === "out" && m.kind === "reply" && m.sendState === "failed");
  const base = await replyCount();
  try {
    sim.sendResult[U] = SKIP;
    let t = Date.now();
    await runOnce("第 1 次 skip");
    assert.ok(sim.visits.includes("sendskip:" + U) && !sim.visits.includes("send:" + U), "前提：调了发送，页面说没法发");
    let f = await failedReplies();
    assert.equal(f.length, 1, "消息记成失败（不是发送中 / 结果不确定）");
    assert.equal(f[0].failReason, SKIP.reason);
    assert.ok(!(await getC(U)).messages.some((m) => ["sending", "unknown"].includes(m.sendState)), "没有发送中 / 结果不确定的消息");
    assert.equal(await replyCount(), base, "今天的回复数没增加");
    let c = await cand();
    assert.equal(c.sendSkips, 1, "sendSkips 记 1 次");
    assert.equal(c.status, "chatting", "第 1 次不转人工");
    assert.equal(c.aiRounds, 0);
    assert.ok(c.replyDueAt >= t + 590 * 6e4, "过一阵再试");
    assert.ok(await hasLog("reply", NICK, "skip", /不是这个人的会话/));
    await makeDue();
    await runOnce("第 2 次 skip");
    assert.equal((await cand()).sendSkips, 2, "sendSkips 累加到 2");
    assert.equal((await failedReplies()).length, 2);
    assert.equal(await replyCount(), base);
    assert.equal((await cand()).status, "chatting", "第 2 次也不转人工");
    delete sim.sendResult[U];
    await makeDue();
    await runOnce("成功回复一次");
    assert.ok(sim.visits.includes("send:" + U));
    assert.equal((await cand()).aiRounds, 1);
    c = await cand();
    assert.equal(c.sendSkips || 0, 0, "成功一次 sendSkips 清零");
    assert.equal(c.status, "chatting");
    assert.equal(await replyCount(), base + 1, "成功的那次算今天的回复数");
    assert.equal(sim.sendArgs.filter((x) => x.uid === U).at(-1).args[1], U, "发送时把目标 userId 传给页面核对");
    sim.chats[U].push({ remoteId: U + ".in2", direction: "in", text: "那具体是做什么呢" });
    sim.sendResult[U] = SKIP;
    await makeDue();
    await runOnce("清零后第 1 次 skip");
    assert.equal((await cand()).status, "chatting", "清零后第 1 次不转人工（没清零的话这里已经是第 3 次）");
    assert.equal((await cand()).sendSkips, 1);
    await makeDue();
    await runOnce("清零后第 2 次 skip");
    assert.equal((await cand()).status, "chatting");
    assert.equal((await cand()).sendSkips, 2);
    const nBefore = notifications.length;
    await makeDue();
    await runOnce("连续第 3 次 → 需人工");
    c = await cand();
    assert.equal(c.status, "needs_human", "连续第 3 次转需人工");
    assert.match(c.handoffReason, /连续 3 次/);
    assert.match(c.handoffReason, /不是这个人的会话/);
    assert.equal(c.sendSkips, 0, "转人工时清零");
    assert.ok(!c.handledAt, "出现在等你处理里");
    assert.equal(c.replyDueAt, 0);
    assert.equal((await failedReplies()).length, 5, "5 次 skip 都记成失败");
    assert.equal(await replyCount(), base + 1, "skip 的都不算今天的回复数");
    assert.equal(sim.visits.filter((v) => v === "send:" + U).length, 0, "这一轮没真的发出去");
    assert.ok(notifications.slice(nBefore).some((n) => n.title === `需要人工：${NICK}`), "发了需要人工的通知");
    assert.ok((await send({ type: "listCandidates", waiting: true })).items.some((x) => x.userId === U));
  } finally {
    delete sim.sendResult[U];
  }
});
async function seedQualified(userId, nickname, positionId) {
  await seed({ userId, nickname, positionId, status: "qualified", screen: { stage: "profile", fit: "yes", score: 90, persona: "设计师" } });
  sim.chats[userId] = [];
}
const greetSettings = (P) => settingsFor(P, { pace: { restEvery: 0, opDelayMin: 600, opDelayMax: 600 } });
async function greetOnce(U, NICK, settings, what) {
  const before = await logCount("greet", NICK);
  const statusBefore = (await getC(U)).candidate.status;
  try {
    await startRun(settings);
    await waitFor(async () => await logCount("greet", NICK) > before || (await getC(U)).candidate.status !== statusBefore, 2e4, what);
  } finally {
    await stopRun();
  }
}
const SKIP_GREET = { ok: false, skip: true, reason: "当前打开的不是这个人的会话" };
const failedGreets = async (U) => (await getC(U)).messages.filter((m) => m.direction === "out" && m.kind === "greet" && m.sendState === "failed");
test("[接手 5] 打招呼时页面说没法发（skip）：开场白记成失败、不算今天的打招呼数、sendSkips 记 1、还是「合适」", async () => {
  const P = "pt5g";
  const U = "t5Greet", NICK = "小T9";
  await seedQualified(U, NICK, P);
  const base = await totalCount("greet");
  const nBefore = notifications.length;
  sim.sendResult[U] = SKIP_GREET;
  try {
    await greetOnce(U, NICK, greetSettings(P), "打招呼做完");
  } finally {
    delete sim.sendResult[U];
  }
  assert.equal(ai.calls.filter((x) => x === "opener:" + NICK).length, 1, "前提：AI 写了一次开场白");
  assert.ok(sim.visits.includes("sendskip:" + U) && !sim.visits.includes("send:" + U), "前提：调了发送，页面说没法发：" + JSON.stringify(sim.visits));
  assert.equal(sim.sendArgs.filter((x) => x.uid === U).at(-1).args[1], U, "发送时把目标 userId 传给页面核对");
  const r = await getC(U);
  assert.deepEqual(outMsgs(r).map((m) => [m.kind, m.sendState, m.failReason]), [["greet", "failed", SKIP_GREET.reason]], "开场白记成失败（不是发送中 / 结果不确定）");
  assert.equal(await totalCount("greet"), base, "今天的打招呼数没增加");
  const c = r.candidate;
  assert.equal(c.sendSkips, 1);
  assert.equal(c.status, "qualified", "第 1 次不转人工，还是「合适」");
  assert.ok(!c.greetedAt, "没记成打过招呼");
  assert.ok(!c.handledAt);
  assert.ok(await hasLog("greet", NICK, "skip", /不是这个人的会话.*不发开场白/));
  assert.deepEqual(notifications.slice(nBefore).filter((x) => (x.title + x.message).includes(NICK)), [], "没有通知");
});
test("[接手 5] 打招呼时页面连续没法发：重试时不把自己那条失败的开场白当成你发的；连续第 3 次转需人工", async () => {
  const P = "pt5g3";
  const U = "t5Greet3", NICK = "小T10";
  await seedQualified(U, NICK, P);
  const settings = greetSettings(P);
  const base = await totalCount("greet");
  const makeDue = () => db.update("candidates", U, (c) => ({ ...c, greetRetryAt: 0 }));
  sim.sendResult[U] = SKIP_GREET;
  try {
    await greetOnce(U, NICK, settings, "第 1 次打招呼");
    assert.equal((await getC(U)).candidate.sendSkips, 1);
    await makeDue();
    await greetOnce(U, NICK, settings, "第 2 次打招呼");
    let c = (await getC(U)).candidate;
    assert.equal(c.status, "qualified", `第 2 次：还是「合适」，没被当成你已自己回复（handoffReason：${c.handoffReason || ""}）`);
    assert.ok(!c.handledAt, "没记接手时间");
    assert.ok(!await hasLog("manual", NICK, "human_replied"), "运行记录里没有「会话里有不是插件发的消息」");
    assert.equal(ai.calls.filter((x) => x === "opener:" + NICK).length, 2, "又写了一次开场白");
    assert.equal(sim.visits.filter((v) => v === "sendskip:" + U).length, 1, "这一轮又调了发送");
    assert.equal(c.sendSkips, 2, "sendSkips 累加到 2");
    assert.equal((await failedGreets(U)).length, 2);
    const nBefore = notifications.length;
    await makeDue();
    await greetOnce(U, NICK, settings, "第 3 次打招呼");
    c = (await getC(U)).candidate;
    assert.equal(c.status, "needs_human", "连续第 3 次转需人工");
    assert.match(c.handoffReason, /连续 3 次/);
    assert.equal(c.sendSkips, 0);
    assert.ok(!c.handledAt, "出现在等你处理里");
    assert.ok(!c.greetedAt);
    assert.equal((await failedGreets(U)).length, 3);
    assert.ok(!(await getC(U)).messages.some((m) => ["sending", "sent", "unknown"].includes(m.sendState)), "没有发出 / 发送中 / 结果不确定的消息");
    assert.equal(await totalCount("greet"), base, "skip 的都不算打招呼数");
    assert.ok(notifications.slice(nBefore).some((n) => n.title === `需要人工：${NICK}`), "发了需要人工的通知");
    assert.ok((await send({ type: "listCandidates", waiting: true })).items.some((x) => x.userId === U));
  } finally {
    delete sim.sendResult[U];
  }
});
