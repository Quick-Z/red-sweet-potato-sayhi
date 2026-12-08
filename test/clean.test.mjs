import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { today } from "../extension/lib/util.js";
const realNow = Date.now;
const t0 = realNow();
const store = {};
const tabs = new Map();
let nextTabId = 100;
let onMessage = null;
const chats = {};
function fakeExec(tab, name, args) {
  const url = new URL(tab.url);
  switch (name) {
    case "pageProbe":
      return { url: tab.url, hasState: true, loggedIn: true, me: { userId: "me", nickname: "我" } };
    case "pageDetectBlock":
      return null;
    case "pageReadChatList":
      return { ok: true, items: [] };
    case "pageReadChat": {
      const uid = args[0] || url.searchParams.get("openUid") || "";
      sim.visits.push("chat:" + uid);
      return { ok: true, ready: true, userId: uid, messages: chats[uid] || [], canSend: true };
    }
    case "pageReadProfile":
      return { ok: false, gone: true, reason: "不读" };
    case "pageReadNote":
      return { ok: false, gone: true, reason: "不读" };
    case "pageSearchState":
      return { notReady: true };
    case "pageReadSearchNotes":
      return [];
    default:
      return { ok: true };
  }
}
const sim = { visits: [] };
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
      if (!tabs.has(id)) throw new Error("No tab: " + id);
      return { ...tabs.get(id) };
    },
    update: async (id, props) => {
      const t = tabs.get(id);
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
    create: async () => null,
    get: async (id) => ({ id, focused: false, state: "minimized" }),
    update: async () => ({}),
    remove: async () => {
    },
    getLastFocused: async () => ({ id: 1 })
  },
  scripting: { executeScript: async ({ target, func, args }) => [{ result: fakeExec(tabs.get(target.tabId), func.name, args || []) }] },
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
await import("../extension/background.js");
const { db } = await import("../extension/lib/db.js");
const T = Date.now() - 36e5;
const WORK_ALL_DAY = { start: "00:00", end: "00:00", browseOutside: true };
const BASE = {
  mode: "screen_only",
  ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" } },
  feishu: {},
  local: { enabled: false },
  limits: { profilePerDay: 100, greetPerDay: 100, searchPerDay: 0, notePerDay: 100, likePerDay: 0, commentPerDay: 0, replyPerDay: 10 },
  search: { minPool: 5, prescreen: false, readSourceNote: false, researchHours: 12, maxBacklog: 100 },
  pace: { restEvery: 0, opDelayMin: 0, opDelayMax: 0 },
  replyDelay: { min: 0, max: 0 },
  maxAiRounds: 10,
  inboxCheck: { start: "00:00", end: "00:00", min: 120, max: 120 },
  workHours: WORK_ALL_DAY,
  positions: [{ id: "p1", prompt: "找设计师", keywords: ["关键词"], enabled: true, target: 0 }]
};
async function reset() {
  for (const s of ["candidates", "messages", "actions", "counters", "positions"]) await db.clear(s);
  store.manual = { queue: [], running: "" };
  store.runner = { running: false, paused: false };
  sim.visits = [];
}
const seed = (c) => db.put("candidates", { nickname: c.userId, positionId: "p1", createdAt: T, updatedAt: T, statusAt: T, ...c });
test("[私信节奏] 每次在设置的最短–最长分钟之间随机，最少 3 分钟", async () => {
  const { inboxWaitMs } = await import("../extension/background.js");
  const s = { inboxCheck: { start: "09:00", end: "21:00", min: 3, max: 5 } };
  const mins = [0, 1, 12345, 987654].map((t) => inboxWaitMs(s, { lastInboxAt: t }) / 6e4);
  for (const m of mins) assert.ok(m >= 3 && m <= 5, `在 3–5 分钟之间：${m}`);
  assert.ok(new Set(mins.map((m) => m.toFixed(4))).size > 1, "不同时间算出来的间隔不一样");
  assert.ok(inboxWaitMs({ inboxCheck: { min: 1, max: 2 } }, { lastInboxAt: 7 }) >= 3 * 6e4, "设置低于 3 分钟也按 3 分钟算");
});
test("[清理 1] 点赞数据：删点赞记录和对方回应，今天的点赞次数保留，失败连击清零", async () => {
  await reset();
  await seed({ userId: "uLike", status: "qualified", like: { state: "liked", at: T }, likeResponses: [{ kind: "like", text: "赞了你", at: T }] });
  await seed({ userId: "uOther", status: "qualified" });
  await db.put("counters", { day: today(), like: 5, likeFailStreak: 2 });
  const r = await send({ type: "cleanData", scope: "like" });
  assert.equal(r.ok, true);
  const c = await db.get("candidates", "uLike");
  assert.equal("like" in c, false);
  assert.equal("likeResponses" in c, false);
  assert.equal((await db.get("candidates", "uOther")).status, "qualified");
  const counters = await db.get("counters", today());
  assert.equal(counters.like, 5, "今天已经用掉的点赞次数不能清掉（防风控）");
  assert.equal(counters.likeFailStreak, 0);
});
test("[清理 2] 私信数据：清消息，在聊的人变「人工已接手」，AI 不会再打开会话；有意向的人保留状态", async () => {
  await reset();
  await seed({
    userId: "uChat",
    status: "chatting",
    greetedAt: T,
    chatUrl: "https://www.xiaohongshu.com/chat?openUid=uChat",
    replyDueAt: 1,
    needsCheck: true,
    inboxPreview: { text: "在吗", at: T },
    aiRounds: 2,
    lastInboundAt: T,
    draft: { state: "writing", at: T },
    greetRetryAt: 1
  });
  await seed({ userId: "uHot", status: "interested", greetedAt: T, lastInboundAt: T });
  await db.add("messages", { userId: "uChat", direction: "out", text: "你好", at: T, sendState: "sent" });
  await db.add("messages", { userId: "uHot", direction: "in", text: "有兴趣", at: T });
  chats.uChat = [{ remoteId: "1", direction: "in", text: "在吗" }];
  store.manual = { queue: [{ kind: "chat", userId: "uChat", key: "chat:uChat", at: T }, { kind: "notice", module: "like", key: "notice:like", at: T }], running: "" };
  const r = await send({ type: "cleanData", scope: "chat" });
  assert.equal(r.ok, true);
  const c = await db.get("candidates", "uChat");
  assert.equal(c.status, "human_took_over");
  assert.equal(c.handoffReason, "私信数据已清理");
  for (const k of ["replyDueAt", "needsCheck", "inboxPreview", "aiRounds", "lastInboundAt", "draft", "greetRetryAt"]) {
    assert.equal(k in c, false, k + " 应该清掉");
  }
  assert.equal(c.greetedAt, T, "打过招呼这件事留着，免得插件再打一次");
  assert.equal((await db.get("candidates", "uHot")).status, "interested", "有意向的人保留状态，只清对话");
  assert.equal(await db.count("messages"), 0);
  const manual = (await chrome.storage.local.get("manual")).manual;
  assert.deepEqual(manual.queue.map((x) => x.key), ["notice:like"], "排队中的私信同步/发送要取消");
  await send({ type: "saveSettings", settings: { ...BASE } });
  store.runner = { ...store.runner || {}, lastInboxAt: Date.now(), nextPageAt: 0 };
  await send({ type: "start" });
  await sleep(300);
  await send({ type: "stop" });
  await sleep(50);
  assert.equal(sim.visits.some((v) => v.startsWith("chat:")), false, "不应该再打开任何会话");
});
test("[清理 3] 评论数据：删评论、互动、私信判断，失败连击清零", async () => {
  await reset();
  await seed({
    userId: "uCmt",
    status: "qualified",
    comment: { state: "sent", text: "写得不错", noteId: "n1", at: T },
    interactions: [{ kind: "like", text: "赞了你的评论", at: T }],
    warm: { dm: true, at: T }
  });
  await db.put("counters", { day: today(), comment: 3, commentFailStreak: 1 });
  await send({ type: "cleanData", scope: "comment" });
  const c = await db.get("candidates", "uCmt");
  assert.equal("comment" in c, false);
  assert.equal("interactions" in c, false);
  assert.equal("warm" in c, false);
  const counters = await db.get("counters", today());
  assert.equal(counters.comment, 3, "今天已经用掉的评论次数不能清掉（防风控）");
  assert.equal(counters.commentFailStreak, 0);
});
test("[清理 5] 清理时插件正在运行：先自动暂停，清完保持暂停", async () => {
  await reset();
  await seed({ userId: "uRun", status: "chatting", greetedAt: T });
  await db.add("messages", { userId: "uRun", direction: "out", text: "你好", at: T });
  store.runner = { running: true, paused: false, nextPageAt: 0 };
  const r = await send({ type: "cleanData", scope: "chat" });
  assert.equal(r.ok, true);
  assert.equal(r.paused, true);
  const runner = (await chrome.storage.local.get("runner")).runner;
  assert.equal(runner.paused, true);
  assert.equal(runner.pauseKind, "user");
  assert.equal(runner.pauseReason, "清理数据前自动暂停");
});
test("[清理 4] 一键全部：五张表清空，设置和密钥保留", async () => {
  await reset();
  await seed({ userId: "uAll", status: "chatting", greetedAt: T, profile: { nickname: "甲" }, sourceNote: { title: "帖子" } });
  await db.add("messages", { userId: "uAll", direction: "out", text: "你好", at: T });
  await db.add("actions", { at: T, type: "control", target: "x", result: "ok", detail: "" });
  await db.put("counters", { day: today(), search: 2 });
  await db.put("positions", { id: "p1", kw: { 词: T }, examples: { u: { nickname: "样例" } } });
  const settings = { ...BASE, ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "secret-key" } } };
  await send({ type: "saveSettings", settings });
  const r = await send({ type: "cleanData", scope: "all" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(await db.count("candidates"), 0);
  assert.equal(await db.count("messages"), 0);
  assert.equal(await db.count("actions"), 1, "只留下这次清理自己的那条记录");
  assert.equal(await db.count("counters"), 0);
  assert.equal(await db.count("positions"), 0);
  const kept = (await chrome.storage.local.get("settings")).settings;
  assert.equal(kept.ai.screen.apiKey, "secret-key");
  assert.equal(kept.positions[0].prompt, "找设计师");
});
