import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { today } from "../extension/lib/util.js";
const realNow = Date.now;
const clock = { real: realNow(), fake: realNow(), speed: 60 };
Date.now = () => clock.fake + (realNow() - clock.real) * clock.speed;
const store = {};
const ME = "me0000000000000000000000";
const sim = { visits: [], chats: {}, notes: {}, likes: {} };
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
      return { ok: true, items: sim.inbox || [] };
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
function settingsFor(posId, { mode = "auto", like = { enabled: true }, limits = {} } = {}) {
  return {
    mode,
    like,
    ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" } },
    feishu: {},
    local: { enabled: false },
    limits: { profilePerDay: 500, greetPerDay: 200, searchPerDay: 0, notePerDay: 500, likePerDay: 20, ...limits },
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
async function runOnce(what, pred = async () => true) {
  ensureWorker();
  store.runner = { ...store.runner || {}, lastInboxAt: Date.now(), nextPageAt: 0, nextAt: 0 };
  sim.visits = [];
  await send({ type: "start" });
  try {
    await waitFor(async () => !(await status()).runner.pumping && await pred(), 3e4, what);
  } finally {
    await stopRun();
  }
}
const resetToday = () => db.update("counters", today(), (c) => ({ ...c || { day: today() }, like: 0, likeFailStreak: 0 }));
const counters = async () => (await status()).counters || {};
const qualified = (uid, nick, pos, score = 90, extra = {}) => seedJudged(uid, nick, pos, "qualified", screenOf("yes", score, "合适"), extra);
test("[点赞 1] 合适的人：先给来源帖子点赞（单独一次页面操作），下一次再打招呼；每人只点一次", async () => {
  const P = "lk1", U = "lk1A";
  await resetToday();
  await qualified(U, "小赞", P);
  await save(settingsFor(P));
  await runOnce("给小赞点赞", async () => await logCount("like", "小赞", "ok") > 0);
  assert.deepEqual(sim.visits, ["note:src小赞", "like:src小赞"], "打开来源帖子点赞，这一次没去打招呼");
  const c = await getC(U);
  assert.equal(c.status, "qualified", "还没打招呼");
  assert.equal(c.like.state, "liked");
  assert.equal(c.like.noteId, "src小赞");
  assert.equal(c.like.from, "source");
  assert.equal((await counters()).like, 1, "今天点了 1 个赞");
  await runOnce("给小赞打招呼", async () => await logCount("greet", "小赞", "ok") > 0);
  assert.deepEqual(sim.visits, ["chat:" + U, "send:" + U], "这次直接打招呼，没再点赞");
  assert.equal((await getC(U)).status, "greeted");
  assert.equal((await counters()).like, 1);
  const { items } = await send({ type: "listEngagements" });
  const rec = items.find((x) => x.userId === U && x.type === "like");
  assert.equal(rec.state, "liked", "控制台「点赞和留言」能看到");
  assert.equal(rec.noteId, "src小赞");
  assert.equal(rec.noteToken, "tk", "带着帖子的 token，能直接打开");
});
test("[点赞 2] 没确认到：记成不确定、不再点，打招呼照常；同一天连续 2 次没点成，当天不再点赞", async () => {
  const P = "lk2";
  await resetToday();
  sim.likes["src小甲"] = { ok: false, clicked: true, uncertain: true, reason: "点了，但 8 秒内没有确认到已赞" };
  sim.likes["src小乙"] = { ok: false, clicked: false, reason: "找不到点赞按钮，没点" };
  await qualified("lk2A", "小甲", P, 95);
  await qualified("lk2B", "小乙", P, 90);
  await qualified("lk2C", "小丙", P, 85);
  await save(settingsFor(P));
  await runOnce("给小甲点赞", async () => await logCount("like", "小甲") > 0);
  assert.deepEqual(sim.visits, ["note:src小甲", "like:src小甲"]);
  assert.equal((await getC("lk2A")).like.state, "unknown");
  assert.equal((await counters()).like, 1, "点了但不确定：额度算用掉");
  await runOnce("给小甲打招呼", async () => await logCount("greet", "小甲", "ok") > 0);
  assert.deepEqual(sim.visits, ["chat:lk2A", "send:lk2A"], "不确定的不再点，直接打招呼");
  await runOnce("给小乙点赞", async () => await logCount("like", "小乙") > 0);
  assert.equal((await getC("lk2B")).like.state, "failed");
  assert.equal((await counters()).like, 1, "确定没点（按钮找不到）：额度退回");
  assert.equal(await logCount("like", "点赞", "stopped"), 1, "连续 2 次没点成：记下今天不再点赞");
  await runOnce("给小乙打招呼", async () => await logCount("greet", "小乙", "ok") > 0);
  await runOnce("给小丙打招呼（今天不再点赞）", async () => await logCount("greet", "小丙", "ok") > 0);
  assert.deepEqual(sim.visits, ["chat:lk2C", "send:lk2C"], "小丙没点赞，直接打招呼");
  assert.equal((await getC("lk2C")).like, void 0, "小丙没有点赞记录：明天之后如果还没打招呼，还能点");
});
test("[点赞 3] 来源帖子看不到了：点主页上第一篇不置顶的；点赞时帖子打不开：记下来，直接打招呼；没有能点的帖子：不开页面", async () => {
  const P = "lk3";
  await resetToday();
  await qualified("lk3A", "小主", P, 95, {
    sourceNote: { gone: true, reason: "当前笔记暂时无法浏览" },
    profile: { ...profileOf("小主", "简介"), notes: [{ id: "top", token: "t", title: "置顶", sticky: true }, { id: "p2", token: "t2", title: "最新一篇", sticky: false }] }
  });
  sim.notes["src小没"] = { gone: true };
  await qualified("lk3B", "小没", P, 90);
  await qualified("lk3C", "小空", P, 85, { source: null, profile: { ...profileOf("小空", "简介"), notes: [] } });
  await save(settingsFor(P));
  await runOnce("给小主的主页帖子点赞", async () => await logCount("like", "小主", "ok") > 0);
  assert.deepEqual(sim.visits, ["note:p2", "like:p2"]);
  assert.equal((await getC("lk3A")).like.from, "profile");
  await runOnce("给小主打招呼", async () => await logCount("greet", "小主", "ok") > 0);
  await runOnce("小没的帖子打不开", async () => await logCount("like", "小没", "gone") > 0);
  assert.deepEqual(sim.visits, ["note:src小没"], "帖子看不到了：没点");
  assert.equal((await getC("lk3B")).like.state, "gone");
  assert.equal((await counters()).like, 1, "没点成的不占额度");
  await runOnce("给小没打招呼", async () => await logCount("greet", "小没", "ok") > 0);
  await runOnce("小空没有能点的帖子：直接打招呼", async () => await logCount("greet", "小空", "ok") > 0);
  assert.deepEqual(sim.visits, ["chat:lk3C", "send:lk3C"], "没有打开任何帖子");
  assert.equal((await getC("lk3C")).like.state, "skipped");
});
test("[点赞 4] 不点的情况：开关关了、今天的点赞额度用完；私信关着时点赞单独做（不打招呼）", async () => {
  const P = "lk4";
  await resetToday();
  await qualified("lk4A", "小关", P, 95);
  await save(settingsFor(P, { like: { enabled: false } }));
  await runOnce("开关关了：直接打招呼", async () => await logCount("greet", "小关", "ok") > 0);
  assert.deepEqual(sim.visits, ["chat:lk4A", "send:lk4A"]);
  assert.equal((await getC("lk4A")).like, void 0);
  await qualified("lk4B", "小额", P, 95);
  await save(settingsFor(P, { limits: { likePerDay: 0 } }));
  await runOnce("额度是 0：直接打招呼", async () => await logCount("greet", "小额", "ok") > 0);
  assert.deepEqual(sim.visits, ["chat:lk4B", "send:lk4B"]);
  await qualified("lk4C", "小找", P, 95);
  await save(settingsFor(P, { mode: "screen_only" }));
  await runOnce("私信关着：单独给小找点赞", async () => await logCount("like", "小找", "ok") > 0);
  assert.deepEqual(sim.visits, ["note:src小找", "like:src小找"], "点了赞");
  await runOnce("私信关着：点过赞以后不打招呼、不再点");
  assert.deepEqual(sim.visits, [], "没有任何页面操作");
  const c = await getC("lk4C");
  assert.equal(c.status, "qualified");
  assert.equal(c.like.state, "liked");
});
test("[开关 1] 私信开着但今天打招呼额度用完：点赞跟着打招呼走，不单独先点", async () => {
  const P = "sw1";
  await resetToday();
  await qualified("sw1A", "小等", P, 95);
  await save(settingsFor(P, { limits: { greetPerDay: 0 } }));
  await runOnce("打招呼额度是 0");
  assert.deepEqual(sim.visits, [], "没点赞、没打招呼");
  assert.equal((await getC("sw1A")).like, void 0);
});
test("[开关 2] 私信关着：照常看私信列表，有人回复就记下来（有新消息），但不打开会话、不自动回", async () => {
  const P = "sw2", U = "sw2A";
  await resetToday();
  await seedJudged(U, "小回", P, "greeted", screenOf("yes", 90, "合适"), { greetedAt: Date.now() - 36e5, chatUrl: "u", needsCheck: false, lastConvSig: "old" });
  await db.add("messages", { userId: U, direction: "out", text: "你好", at: Date.now() - 36e5, by: "ai", sendState: "sent", kind: "greet" });
  sim.inbox = [{ userId: U, kind: "c2c", name: "小回", summary: "你好呀，请问是？", timeText: "刚刚", unread: "1" }];
  await save(settingsFor(P, { mode: "screen_only" }));
  try {
    store.runner = { ...store.runner || {}, lastInboxAt: 0 };
    ensureWorker();
    store.runner = { ...store.runner, nextPageAt: 0, nextAt: 0 };
    sim.visits = [];
    await send({ type: "start" });
    await waitFor(async () => !(await status()).runner.pumping && await logCount("inbox", "私信列表", "ok") > 0, 3e4, "看私信列表");
    await stopRun();
    assert.deepEqual(sim.visits, ["inbox"], "只看了列表，没打开他的会话");
    const c = await getC(U);
    assert.equal(c.needsCheck, true);
    assert.equal(c.inboxPreview.text, "你好呀，请问是？");
    const st = await status();
    assert.ok(st.newMessages.some((m) => m.userId === U), "「有新消息」里有他");
    await runOnce("私信关着：不去回他");
    assert.ok(!sim.visits.some((v) => v.startsWith("chat:") || v.startsWith("send:")), "没打开会话、没发消息");
  } finally {
    sim.inbox = [];
  }
});
test("[开关 3] 弹窗里的开关：只改私信、点赞、留言这三项，别的设置不动；状态里带着三个开关", async () => {
  const P = "sw3";
  await save(settingsFor(P, { limits: { likePerDay: 7 } }));
  let r = await send({ type: "setSwitches", greet: false, like: false });
  assert.deepEqual(r.switches, { greet: false, like: false, comment: true });
  let st = await status();
  assert.deepEqual(st.switches, { greet: false, like: false, comment: true });
  assert.equal(st.mode, "screen_only");
  assert.equal(st.limits.likePerDay, 7, "别的设置没动");
  r = await send({ type: "setSwitches", greet: true, comment: false });
  assert.deepEqual(r.switches, { greet: true, like: false, comment: false });
  st = await status();
  assert.equal(st.mode, "auto");
});
test("[点赞 6] 点赞时小红书提示操作频繁：记成不确定，整个插件暂停，不接着打招呼", async () => {
  const P = "lk6", U = "lk6A";
  await resetToday();
  sim.likes["src小限"] = { ok: false, clicked: true, uncertain: true, reason: "小红书提示：操作频繁", block: { kind: "limit", reason: "小红书提示：操作频繁" } };
  await qualified(U, "小限", P);
  await save(settingsFor(P));
  ensureWorker();
  store.runner = { ...store.runner || {}, lastInboxAt: Date.now(), nextPageAt: 0, nextAt: 0 };
  sim.visits = [];
  await send({ type: "start" });
  try {
    await waitFor(async () => (await status()).runner.pauseKind === "limit", 3e4, "因为操作频繁暂停");
  } finally {
    await stopRun();
  }
  assert.deepEqual(sim.visits, ["note:src小限", "like:src小限"], "暂停了，没去打招呼");
  const c = await getC(U);
  assert.equal(c.status, "qualified");
  assert.equal(c.like.state, "unknown", "点了：记成不确定，以后不再点");
  assert.equal((await counters()).like, 1);
});
test("[点赞 5] 打开帖子以后、点之前，你在控制台把他设成了不再联系：不点，额度退回", async () => {
  const P = "lk5", U = "lk5A";
  await resetToday();
  await qualified(U, "小改", P);
  await save(settingsFor(P));
  sim.onReadNote = (noteId) => {
    sim.onReadNote = null;
    if (noteId === "src小改") send({ type: "setCandidateStatus", userId: U, status: "do_not_contact" });
  };
  try {
    await runOnce("点赞前人工改了", async () => await logCount("like", "小改", "skip") > 0);
  } finally {
    sim.onReadNote = null;
  }
  assert.deepEqual(sim.visits, ["note:src小改"], "打开了帖子，但没点");
  const c = await getC(U);
  assert.equal(c.status, "do_not_contact");
  assert.equal(c.like, void 0);
  assert.equal((await counters()).like || 0, 0, "额度退回");
});
