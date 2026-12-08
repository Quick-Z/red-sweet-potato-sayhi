import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { openerMessages, replyMessages } from "../extension/lib/prompts.js";
const realNow = Date.now;
const clock = { real: realNow(), fake: realNow(), speed: 60 };
Date.now = () => clock.fake + (realNow() - clock.real) * clock.speed;
const store = {};
const ME = "me0000000000000000000000";
const sim = { visits: [], chats: {} };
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
const msgsOf = async (userId) => (await send({ type: "getCandidate", userId })).messages;
const logs = async () => (await send({ type: "log", limit: 1e3 })).items;
const logCount = async (type, target, result) => (await logs()).filter((a) => a.type === type && a.target === target && (!result || a.result === result)).length;
const aiCalls = (kind, nick) => ai.calls.filter((c) => c.kind === kind && (nick === void 0 || c.nick === nick));
const visitsOf = (uid) => sim.visits.filter((v) => v.endsWith(":" + uid));
const patchC = (userId, patch) => db.update("candidates", userId, (c) => ({ ...c, ...patch }));
const rest = (c) => {
  const { updatedAt, promptSnap, ...x } = c;
  return x;
};
const T = Date.now() - 36e5;
const chatUrlOf = (uid) => `https://www.xiaohongshu.com/chat?openUid=${uid}`;
const GREET = "你好呀，看到你分享的作品很有感觉";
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
async function seedOut(userId, text, sendState = "sent") {
  await db.add("messages", { userId, direction: "out", text, at: T, by: "ai", sendState, kind: "greet" });
  if (sendState === "sent") (sim.chats[userId] = sim.chats[userId] || []).push({ remoteId: userId + ".1", direction: "out", text });
}
async function seedIn(userId, text) {
  await db.add("messages", { userId, direction: "in", text, at: T + 1e3, remoteId: userId + ".2", by: "unknown", sendState: "received" });
  (sim.chats[userId] = sim.chats[userId] || []).push({ remoteId: userId + ".2", direction: "in", text });
}
async function seedGreeted(userId, nickname, positionId, status2 = "greeted", extra = {}) {
  await seedJudged(userId, nickname, positionId, status2, screenOf("yes", 90, "合适"), {
    greetedAt: T,
    chatUrl: chatUrlOf(userId),
    lastOutboundAt: T,
    opener: GREET,
    needsCheck: false,
    aiRounds: 0,
    replyDueAt: 0,
    ...extra
  });
  await seedOut(userId, GREET);
}
const ALL_DAY = { start: "00:00", end: "00:00", browseOutside: true };
function settingsFor(posId, prompt, { keywords = [], mode = "auto", search = {}, limits = {} } = {}) {
  return {
    mode,
    ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" } },
    feishu: {},
    local: { enabled: false },
    limits: { profilePerDay: 500, greetPerDay: 200, searchPerDay: 200, notePerDay: 500, ...limits },
    search: { minPool: 5, prescreen: false, readSourceNote: false, researchHours: 12, maxBacklog: 100, minScore: 60, ...search },
    pace: { restEvery: 0, opDelayMin: 600, opDelayMax: 600 },
    like: { enabled: false },
    replyDelay: { min: 600, max: 600 },
    maxAiRounds: 10,
    inboxCheck: { start: "00:00", end: "00:00", min: 120, max: 120 },
    workHours: ALL_DAY,
    positions: [{ id: posId, prompt, keywords, enabled: true, target: 0 }]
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
test("[新一轮 1] AI 想的搜索词：改了需求保存后作废，AI 按新需求重新想，接着搜的是新词", async () => {
  const P = "pr1";
  const OLD = "旧需求一：找室内设计师，打个招呼就好";
  const NEW = "新需求一：找插画师，打个招呼就好";
  ai.hooks = { plan: ({ prompt }) => ({ keywords: [prompt.includes(NEW) ? "插画师日常" : prompt.includes(OLD) ? "室内设计师日常" : "不该出现"] }) };
  try {
    await save(settingsFor(P, OLD));
    const plans0 = aiCalls("plan").length;
    await runOnce("按旧需求想搜索词、搜索");
    const first = aiCalls("plan").slice(plans0);
    assert.equal(first.length, 1, "前提：按旧需求想了一次搜索词");
    assert.ok(first[0].prompt.includes(OLD));
    assert.deepEqual(sim.visits, ["search:室内设计师日常"], "前提：搜的是按旧需求想的词");
    const r = await save(settingsFor(P, NEW));
    assert.deepEqual(r.newRound, { kept: 0, rejudge: 0, retitle: 0 }, "保存时发现换了需求");
    await runOnce("按新需求重新想搜索词、搜索");
    const second = aiCalls("plan").slice(plans0 + 1);
    assert.equal(second.length, 1, "旧的搜索词作废了，AI 重新想了一次：" + JSON.stringify(ai.calls.slice(-5).map((c) => c.key)));
    assert.ok(second[0].prompt.includes(NEW), "AI 收到的是新需求");
    assert.ok(!second[0].prompt.includes(OLD), "AI 收到的不是旧需求");
    assert.deepEqual(sim.visits, ["search:插画师日常"], "接着搜的是新想的词：" + JSON.stringify(sim.visits));
  } finally {
    ai.hooks = {};
  }
});
test("[新一轮 1] 改了需求一保存，AI 马上按新需求想搜索词（不用等开始），设置页能看到；同一时间只想一次", async () => {
  const P = "pr1c";
  const OLD = "旧需求一c：找室内设计师，打个招呼就好";
  const NEW = "新需求一c：找动漫读者，打个招呼就好";
  ai.hooks = { plan: ({ prompt }) => ({ keywords: [prompt.includes(NEW) ? "追番日常" : "室内设计日常"] }) };
  try {
    await save(settingsFor(P, OLD));
    await runOnce("按旧需求想搜索词、搜索");
    let info = await send({ type: "keywordInfo", positionId: P });
    assert.deepEqual([info.source, info.keywords, info.stale], ["ai", ["室内设计日常"], false]);
    const plans0 = aiCalls("plan").length;
    await save(settingsFor(P, NEW));
    await waitFor(async () => (await send({ type: "keywordInfo", positionId: P })).keywords[0] === "追番日常", 5e3, "保存后马上想新搜索词");
    info = await send({ type: "keywordInfo", positionId: P });
    assert.equal(info.stale, false, "是按现在的需求想的");
    assert.equal(aiCalls("plan").length - plans0, 1, "没开始也已经想好了");
    await runOnce("接着搜");
    assert.deepEqual(sim.visits, ["search:追番日常"]);
    assert.equal(aiCalls("plan").length - plans0, 1, "开始以后没再叫 AI 想一遍");
    ai.hooks = { plan: () => ({ keywords: ["动漫安利", "漫画推荐"] }) };
    info = await send({ type: "planKeywords", positionId: P });
    assert.deepEqual(info.keywords, ["动漫安利", "漫画推荐"]);
  } finally {
    ai.hooks = {};
  }
});
test("[新一轮 1] 自己填的搜索词：改了需求也不让 AI 重新想，照用", async () => {
  const P = "pr1b";
  const OLD = "旧需求一b：找室内设计师";
  const NEW = "新需求一b：找插画师";
  const plans0 = aiCalls("plan").length;
  await save(settingsFor(P, OLD, { keywords: ["自填甲", "自填乙"] }));
  await runOnce("按自己填的词搜索");
  assert.deepEqual(sim.visits, ["search:自填甲"], "前提：搜的是自己填的第一个词");
  const r = await save(settingsFor(P, NEW, { keywords: ["自填甲", "自填乙"] }));
  assert.deepEqual(r.newRound, { kept: 0, rejudge: 0, retitle: 0 }, "保存时发现换了需求");
  await runOnce("换需求后接着搜");
  assert.deepEqual(sim.visits, ["search:自填乙"], "接着用自己填的第二个词：" + JSON.stringify(sim.visits));
  assert.equal(aiCalls("plan").length, plans0, "自己填了搜索词，AI 一次都没被叫去想搜索词");
});
test("[新一轮 2] 保存返回新一轮计数；合适 / 待定的人按新需求重新判断（不再打开页面），只看过标题的重新初筛，不合适的不动，已联系的记下旧需求", async () => {
  const P = "pr2";
  const OLD = "旧需求二：找室内设计师，打个招呼就好";
  const NEW = "新需求二：找插画师，打个招呼就好";
  const ids = { Q: "r2Q", M: "r2M", F: "r2F", R: "r2R", RT: "r2RT", G: "r2G", S: "r2S" };
  const qScreen = screenOf("yes", 88, "室内设计作品多");
  const mScreen = screenOf("maybe", 50, "可能是设计师");
  await seedJudged(ids.Q, "小合", P, "qualified", qScreen, { aiFails: 1, greetRetryAt: Date.now() + 36e5, writeFails: 1 });
  await seedJudged(ids.M, "小待", P, "maybe", mScreen, { manualStatus: true });
  await seed(ids.F, "小标", P, "found", { prescreen: { keep: "yes", reason: "像设计师" }, source: sourceOf("小标", "我的插画练习第30天") });
  await seedJudged(ids.R, "小否", P, "screened_reject", screenOf("no", 20, "是商家"));
  await seed(ids.RT, "小题", P, "screened_reject", { prescreen: { keep: "no", reason: "无关" }, screen: { stage: "title", fit: "no", reason: "无关", at: T } });
  await seedGreeted(ids.G, "小招", P);
  await seedGreeted(ids.S, "小聊", P, "chatting", { promptSnap: "更早的需求" });
  const before = {};
  for (const id of Object.values(ids)) before[id] = await getC(id);
  ai.hooks = {
    screen: ({ prompt, nick }) => !prompt.includes(NEW) ? { fit: "yes", score: 99, reasons: ["旧需求"], risks: [], persona: "" } : nick === "小合" ? { fit: "no", score: 20, reasons: ["不是插画师"], risks: [], persona: "室内设计师" } : { fit: "yes", score: 85, reasons: ["画插画"], risks: [], persona: "插画师" },
    prescreen: ({ prompt }) => ({ items: [{ i: 0, keep: prompt.includes(NEW) ? "no" : "yes", reason: prompt.includes(NEW) ? "按新需求不相关" : "旧需求" }] })
  };
  const settings = (prompt) => settingsFor(P, prompt, { mode: "screen_only", keywords: ["kw2"], search: { prescreen: true, readSourceNote: true }, limits: { searchPerDay: 0 } });
  try {
    await save(settings(OLD));
    const logs0 = await logCount("control", "换了需求");
    const r = await save(settings(NEW));
    assert.deepEqual(r.newRound, { kept: 1, rejudge: 2, retitle: 1 }, "计数：小招按原需求聊完（小聊早就记下了不算），小合小待重新判断，小标重新看标题");
    assert.equal(await logCount("control", "换了需求"), logs0 + 1, "写了一条运行记录");
    assert.match((await logs()).find((a) => a.type === "control" && a.target === "换了需求").detail, /2 人按新需求重新判断，1 人重新看标题；1 个已经联系过的人/);
    for (const [id, old] of [[ids.Q, qScreen], [ids.M, mScreen]]) {
      const c = await getC(id);
      assert.equal(c.status, "found", `${c.nickname}：回到待筛选`);
      assert.equal(c.screen, void 0, `${c.nickname}：旧判断清掉`);
      assert.deepEqual(c.oldScreen, old, `${c.nickname}：旧判断存进 oldScreen`);
      for (const k of ["aiFails", "manualStatus", "greetRetryAt", "writeFails"]) assert.equal(c[k], void 0, `${c.nickname}：${k} 清掉`);
      assert.deepEqual(c.profile, before[id].profile, `${c.nickname}：主页留着，不用再打开`);
      assert.deepEqual(c.sourceNote, before[id].sourceNote, `${c.nickname}：帖子正文留着，不用再打开`);
      assert.ok(c.feishuDirty, `${c.nickname}：状态变了，要同步飞书`);
      assert.equal(c.promptSnap, void 0, `${c.nickname}：没联系过，不记旧需求`);
    }
    const f = await getC(ids.F);
    assert.equal(f.status, "found");
    assert.equal(f.prescreen, void 0, "小标：标题初筛结果清掉，按新需求重新看标题");
    assert.deepEqual(await getC(ids.R), before[ids.R], "小否（看过主页不合适）不动");
    assert.deepEqual(await getC(ids.RT), before[ids.RT], "小题（看标题不合适）不动");
    const g = await getC(ids.G);
    assert.equal(g.promptSnap, OLD, "小招：记下原来的需求");
    assert.deepEqual(rest(g), rest(before[ids.G]), "小招：除了记下原来的需求，别的不动");
    assert.equal((await getC(ids.S)).promptSnap, "更早的需求", "小聊：早就记下的需求不覆盖");
    const n0 = ai.calls.length;
    await runOnce("按新需求重新判断", async () => !["found"].includes((await getC(ids.Q)).status) && (await getC(ids.M)).status !== "found" && (await getC(ids.F)).status !== "found");
    const calls = ai.calls.slice(n0);
    assert.deepEqual(sim.visits, [], "没有打开任何小红书页面（主页、帖子、搜索）：" + JSON.stringify(sim.visits));
    assert.deepEqual(calls.map((c) => c.key).sort(), ["prescreen", "screen:小合", "screen:小待"].sort(), "只有这三个 AI 任务：" + JSON.stringify(calls.map((c) => c.key)));
    for (const c of calls) {
      assert.ok(c.prompt.includes(NEW), `${c.key}：AI 收到的是新需求`);
      assert.ok(!c.prompt.includes(OLD), `${c.key}：AI 收到的不是旧需求`);
    }
    assert.ok(calls.find((c) => c.kind === "prescreen").prompt.includes("我的插画练习第30天"), "标题初筛看的是小标的帖子标题");
    const q = await getC(ids.Q);
    assert.equal(q.status, "screened_reject", "小合：按新需求不合适");
    assert.equal(q.screen.stage, "profile");
    assert.deepEqual(q.oldScreen, qScreen, "小合：旧判断还留着");
    const m = await getC(ids.M);
    assert.equal(m.status, "qualified", "小待：按新需求合适");
    assert.equal(m.screen.score, 85);
    const f2 = await getC(ids.F);
    assert.equal(f2.status, "screened_reject", "小标：按新需求看标题不相关");
    assert.equal(f2.screen.stage, "title");
    assert.deepEqual(await getC(ids.R), before[ids.R], "小否：运行以后也没动");
    assert.deepEqual(await getC(ids.RT), before[ids.RT], "小题：运行以后也没动");
  } finally {
    ai.hooks = {};
  }
});
test("[新一轮 3] 已经在聊的人：换需求以后到点回复，AI 收到的是原来的需求；换需求以后新打招呼的人记下新需求", async () => {
  const P = "pr3";
  const OLD = "旧需求三：找摄影师，打个招呼就好";
  const NEW = "新需求三：找插画师，夸一下作品";
  const G1 = "r3G1", C1 = "r3C1", G2 = "r3G2";
  const settings = (prompt) => settingsFor(P, prompt, { keywords: ["kw3"], limits: { searchPerDay: 0 } });
  await seedJudged(G1, "小一", P, "qualified", screenOf("yes", 90, "摄影作品多"));
  await save(settings(OLD));
  await runOnce("按旧需求给小一打招呼", async () => await logCount("greet", "小一", "ok") > 0);
  assert.deepEqual(visitsOf(G1), ["chat:" + G1, "send:" + G1], "前提：给小一发了开场白");
  const g1 = await getC(G1);
  assert.equal(g1.status, "greeted");
  assert.equal(g1.promptSnap, OLD, "打招呼时记下当时的需求");
  assert.ok(aiCalls("opener", "小一")[0].prompt.includes(OLD), "开场白按旧需求写");
  await seedGreeted(C1, "小二", P, "chatting", { replyDueAt: 0, lastInboundAt: T });
  await seedIn(C1, "你好，有什么事吗");
  const r = await save(settings(NEW));
  assert.deepEqual(r.newRound, { kept: 1, rejudge: 0, retitle: 0 }, "小二补记旧需求（小一打招呼时已经记过）");
  assert.equal((await getC(C1)).promptSnap, OLD, "小二：补记原来的需求");
  assert.equal((await getC(C1)).status, "chatting", "小二：状态不变");
  assert.equal((await getC(G1)).promptSnap, OLD, "小一：还是打招呼时的需求");
  sim.chats[G1].push({ remoteId: G1 + ".in1", direction: "in", text: "你好呀，请问是？" });
  await patchC(G1, { status: "chatting", replyDueAt: Date.now() - 2e3, lastInboundAt: Date.now() });
  await patchC(C1, { replyDueAt: Date.now() - 1e3 });
  await runOnce("回复小一", async () => await logCount("reply", "小一", "ok") > 0);
  await runOnce("回复小二", async () => await logCount("reply", "小二", "ok") > 0);
  for (const [uid, nick] of [[G1, "小一"], [C1, "小二"]]) {
    const replies = aiCalls("reply", nick);
    assert.equal(replies.length, 1, `${nick}：AI 写了一次回复`);
    assert.ok(replies[0].prompt.includes(OLD), `${nick}：AI 收到的是原来的需求`);
    assert.ok(!replies[0].prompt.includes(NEW), `${nick}：AI 收到的不是新需求`);
    assert.ok(sim.chats[uid].some((m) => m.direction === "out" && m.text === "在的"), `${nick}：回复发出去了`);
    const c = await getC(uid);
    assert.equal(c.status, "chatting");
    assert.equal(c.aiRounds, 1);
    assert.equal(c.promptSnap, OLD, `${nick}：回复以后还记着原来的需求`);
  }
  await seedJudged(G2, "小三", P, "qualified", screenOf("yes", 90, "画插画"));
  await runOnce("按新需求给小三打招呼", async () => await logCount("greet", "小三", "ok") > 0);
  assert.deepEqual(visitsOf(G2), ["chat:" + G2, "send:" + G2], "给小三发了开场白");
  const opener = aiCalls("opener", "小三");
  assert.equal(opener.length, 1);
  assert.ok(opener[0].prompt.includes(NEW) && !opener[0].prompt.includes(OLD), "小三的开场白按新需求写");
  assert.equal((await getC(G2)).promptSnap, NEW, "小三：记下新需求");
});
test("[新一轮 4] 只改首尾空白不算换需求：不重新想搜索词、不动任何人；手动 newRound 消息能补跑", async () => {
  const P = "pr4";
  const OLD = "旧需求四：找设计师，打个招呼就好";
  const Q = "r4Q", G = "r4G";
  const qScreen = screenOf("yes", 90, "合适");
  await seedJudged(Q, "小四", P, "qualified", qScreen);
  await seedGreeted(G, "小四招", P);
  const settings = (prompt) => settingsFor(P, prompt, { mode: "screen_only" });
  const plans0 = aiCalls("plan").length;
  await save(settings(OLD));
  await runOnce("想搜索词、搜索");
  assert.equal(aiCalls("plan").length, plans0 + 1, "前提：想了一次搜索词");
  assert.deepEqual(sim.visits, ["search:计划词"], "前提：搜了一次");
  const q0 = await getC(Q), g0 = await getC(G);
  const rounds0 = await logCount("control", "换了需求");
  const r = await save(settings(`  
${OLD}  

`));
  assert.equal(r.newRound, null, "只是首尾空白不同，不算换需求");
  assert.equal(r.settings.positions[0].prompt, OLD);
  assert.equal(await logCount("control", "换了需求"), rounds0, "没有「换了需求」的运行记录");
  assert.deepEqual(await getC(Q), q0, "合适的人不动");
  assert.deepEqual(await getC(G), g0, "已联系的人不动（不记 promptSnap）");
  await runOnce("保存以后接着运行");
  assert.equal(aiCalls("plan").length, plans0 + 1, "搜索词没作废，不重新想");
  assert.deepEqual(sim.visits, [], "关键词刚搜过，不再搜");
  const EARLIER = "更早的需求四：找摄影师";
  const m = await send({ type: "newRound", positionId: P, oldPrompt: EARLIER });
  assert.equal(m.error, void 0, m.error);
  assert.deepEqual(m, { ok: true, kept: 1, rejudge: 1, retitle: 0 });
  assert.equal(await logCount("control", "换了需求"), rounds0 + 1, "写了一条运行记录");
  const q = await getC(Q);
  assert.equal(q.status, "found", "合适的人回到待筛选");
  assert.deepEqual(q.oldScreen, qScreen);
  assert.equal((await getC(G)).promptSnap, EARLIER, "已联系的人记下手动给的原需求");
});
test("[新一轮 5] 安全：换需求不会让已联系的人重新被判断、重新打招呼；「人工已接手」「不再联系」的人不动", async () => {
  const P = "pr5";
  const OLD = "旧需求五：找设计师，打个招呼就好";
  const NEW = "新需求五：找插画师，打个招呼就好";
  const ids = { K1: "r5K1", K2: "r5K2", K3: "r5K3", H1: "r5H1", H2: "r5H2", D1: "r5D1", D2: "r5D2" };
  await seedJudged(ids.K1, "联一", P, "qualified", screenOf("yes", 90, "合适"));
  await seedOut(ids.K1, GREET, "sending");
  await seedJudged(ids.K2, "联二", P, "maybe", screenOf("maybe", 50, "待定"), { chatUrl: chatUrlOf(ids.K2) });
  await seedGreeted(ids.K3, "联三", P);
  await seedGreeted(ids.H1, "人接", P, "human_took_over", { handledAt: T, handoffReason: "你在控制台点了「我来接手」" });
  await seedIn(ids.H1, "想详细了解一下");
  await seedGreeted(ids.H2, "人意", P, "interested", { handledAt: T, handoffReason: "对方有意向", aiRounds: 2 });
  await seedGreeted(ids.D1, "不联", P, "do_not_contact");
  await seedJudged(ids.D2, "不联二", P, "do_not_contact", screenOf("yes", 90, "合适"), { manualStatus: true });
  const before = {};
  for (const id of Object.values(ids)) before[id] = await getC(id);
  ai.hooks = { screen: () => ({ fit: "yes", score: 95, reasons: ["合适"], risks: [], persona: "" }) };
  const settings = (prompt) => settingsFor(P, prompt, { keywords: ["kw5"], limits: { searchPerDay: 0 } });
  try {
    await save(settings(OLD));
    const r = await save(settings(NEW));
    assert.deepEqual(r.newRound, { kept: 6, rejudge: 0, retitle: 0 }, "联系过的 6 个人都按原来的需求，没有人被放回待筛选");
    for (const id of [ids.K1, ids.K2, ids.K3, ids.H1, ids.H2, ids.D1]) {
      const c = await getC(id);
      assert.equal(c.promptSnap, OLD, `${c.nickname}：记下原来的需求`);
      assert.deepEqual(rest(c), rest(before[id]), `${c.nickname}：状态、判断、接手标记、回复时间都不动`);
    }
    assert.deepEqual(await getC(ids.D2), before[ids.D2], "不联二（没联系过的「不再联系」）一点都不动");
    const n0 = ai.calls.length;
    await runOnce("换需求以后运行", async () => await logCount("greet", "联一") > 0);
    const calls = ai.calls.slice(n0).map((c) => c.key);
    assert.ok(!sim.visits.some((v) => v.startsWith("send:")), "没有给任何人发消息：" + JSON.stringify(sim.visits));
    assert.deepEqual(calls.filter((k) => /^(screen|opener|reply)/.test(k)), [], "没有重新判断、没写开场白和回复：" + JSON.stringify(calls));
    assert.deepEqual((await msgsOf(ids.K1)).map((m) => [m.direction, m.sendState]), [["out", "sending"]], "联一：还是只有那一条结果不确定的消息");
    assert.equal((await getC(ids.K1)).status, "needs_human", "联一：按原来的规则交给人核对，不重发");
    for (const id of [ids.K2, ids.K3, ids.H1, ids.H2, ids.D1, ids.D2]) {
      const c = await getC(id);
      assert.equal(c.status, before[id].status, `${c.nickname}：运行以后状态也没变`);
      assert.equal(c.handledAt, before[id].handledAt, `${c.nickname}：接手标记没变`);
    }
  } finally {
    ai.hooks = {};
  }
});
test("[新一轮 提示词] 开场白和回复的提示词写明小红书私信的风险；回复还要求对方要联系方式时不给、转人工", () => {
  const pos = { prompt: "找设计师，打个招呼" };
  const cand = { nickname: "小测", profile: profileOf("小测", "设计师") };
  const opener = openerMessages(pos, cand, [], []);
  const reply = replyMessages(pos, cand, [{ direction: "in", text: "你好" }], 0, 3, []);
  const sys = (msgs) => msgs.find((m) => m.role === "system").content;
  const RISK = ["封号", "限流", "绿泡泡", "卫星号", "B站", "抖音", "闲鱼", "加群", "拉群", "私你", "兼职", "返现", "刷单", "拆开写", "长篇大论"];
  for (const [name, msgs] of [["开场白", opener], ["回复", reply]]) {
    for (const k of RISK) assert.ok(sys(msgs).includes(k), `${name}的 system 提示词里有「${k}」`);
    assert.ok(!msgs.find((m) => m.role === "user").content.includes("封号"), `${name}：风险说明放在 system 里，不混进候选人数据`);
  }
  assert.ok(sys(reply).includes("对方主动问你要微信"), "回复：对方主动要微信等联系方式");
  assert.match(sys(reply), /对方主动问你要微信[^\n]*不要给[^\n]*handoff 填 true/, "回复：不给联系方式，转人工");
  assert.ok(!sys(opener).includes("对方主动问你要微信"), "开场白里没有这条（还没聊上）");
});
