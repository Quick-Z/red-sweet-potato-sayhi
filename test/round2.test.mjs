import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { normalizeSettings, normTime } from "../extension/lib/util.js";
import { describe } from "../extension/lib/status.js";
import { inWorkHours } from "../extension/lib/rules.js";
const realNow = Date.now;
const t0 = realNow();
Date.now = () => t0 + (realNow() - t0) * 60;
const store = {};
const ME = "me0000000000000000000000";
const SEARCH = {};
const sim = { visits: [], chats: {}, block: null, searchRunners: [] };
const chatKey = (url) => new URL(url).searchParams.get("openUid") || "";
function fakeExec(tab, name, args) {
  const url = new URL(tab.url);
  switch (name) {
    case "pageProbe":
      return { url: tab.url, hasState: true, loggedIn: true, me: { userId: ME, nickname: "测试账号" } };
    case "pageDetectBlock":
      return sim.block && sim.block.match.test(tab.url) ? sim.block.result : null;
    case "pageSearchState": {
      const kw = url.searchParams.get("keyword");
      return { ready: true, keyword: kw, count: (SEARCH[kw] || []).length, sortedNewest: true };
    }
    case "pageSearchSortNewest":
      return { ok: true };
    case "pageSearchScroll":
      return { count: 0, loaded: 0 };
    case "pageReadSearchNotes": {
      const kw = url.searchParams.get("keyword");
      sim.visits.push("search:" + kw);
      sim.searchRunners.push({ kw, runner: structuredClone(store.runner) });
      return SEARCH[kw] || [];
    }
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
const badge = { text: null, color: null, title: null };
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
    get: async () => ({ id: 1, focused: false, state: "minimized" }),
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
  action: {
    setBadgeText: async ({ text }) => {
      badge.text = text;
    },
    setBadgeBackgroundColor: async ({ color }) => {
      badge.color = color;
    },
    setTitle: async ({ title }) => {
      badge.title = title;
    }
  }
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
const bg = await import("../extension/background.js");
const { db } = await import("../extension/lib/db.js");
const status = () => send({ type: "status" });
const getC = (userId) => send({ type: "getCandidate", userId });
const logs = async () => (await send({ type: "log", limit: 1e3 })).items;
const outCount = (r) => r.messages.filter((m) => m.direction === "out").length;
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
async function seedQualified(userId, nickname, positionId, extra = {}) {
  await seed({ userId, nickname, positionId, status: "qualified", screen: { stage: "profile", fit: "yes", score: 90, persona: "设计师" }, ...extra });
}
const ALL_DAY = { start: "00:00", end: "00:00", browseOutside: true };
const pad = (n) => String(n).padStart(2, "0");
const hhmm = (min) => {
  const m = (min % 1440 + 1440) % 1440;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
};
const nowReal = new Date();
const nowMin = nowReal.getHours() * 60 + nowReal.getMinutes();
const PAST_HOURS = { start: hhmm(nowMin - 180), end: hhmm(nowMin - 120) };
const BASE = {
  mode: "auto",
  ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" } },
  feishu: { appId: "a", appSecret: "s", notifyType: "chat_id", notifyId: "oc_x" },
  local: { enabled: false },
  limits: { profilePerDay: 500, greetPerDay: 200, searchPerDay: 200, notePerDay: 500 },
  search: { minPool: 5, prescreen: false, readSourceNote: false, researchHours: 12, maxBacklog: 100 },
  pace: { restEvery: 0, opDelayMin: 10, opDelayMax: 10 },
  replyDelay: { min: 0, max: 0 },
  maxAiRounds: 3,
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
async function startRun(settings) {
  await send({ type: "saveSettings", settings });
  store.runner = { ...store.runner || {}, lastInboxAt: Date.now(), nextPageAt: 0 };
  sim.visits = [];
  await send({ type: "start" });
}
async function stopRun() {
  await send({ type: "stop" });
  await settle();
}
test("[1 竞态] 写回复时人工点了「我来接手」/「不再联系」：不发消息，状态和接手时间不变，运行记录有 skip", async () => {
  const P = "p1r";
  await seedChatting("r1Take", "小R1", P);
  await seedChatting("r1Dnc", "小R2", P, { replyDueAt: 2 });
  let took = null, dnc = null;
  ai.hooks["reply:小R1"] = async () => {
    took = await send({ type: "takeOver", userId: "r1Take" });
    return { message: "好的，我们约个时间聊聊", intent: "interested", handoff: false, summary: "对方有兴趣", nextStep: "约时间" };
  };
  ai.hooks["reply:小R2"] = async () => {
    dnc = await send({ type: "setCandidateStatus", userId: "r1Dnc", status: "do_not_contact" });
    return { message: "在的", intent: "undecided", handoff: false, summary: "", nextStep: "" };
  };
  try {
    await startRun(settingsFor(P));
    await waitFor(() => ai.calls.includes("reply:小R1") && ai.calls.includes("reply:小R2"), 2e4, "两个人都让 AI 写了回复");
    await waitSettled("回复完待命");
  } finally {
    delete ai.hooks["reply:小R1"];
    delete ai.hooks["reply:小R2"];
    await stopRun();
  }
  assert.equal(took && took.error, void 0, took && took.error);
  assert.equal(dnc && dnc.error, void 0, dnc && dnc.error);
  assert.ok(took.candidate.handledAt > 0);
  assert.ok(!sim.visits.includes("send:r1Take"), "接手了就不发：" + JSON.stringify(sim.visits));
  assert.ok(!sim.visits.includes("send:r1Dnc"), "不再联系就不发");
  let r = await getC("r1Take");
  assert.equal(r.candidate.status, "human_took_over");
  assert.equal(r.candidate.handledAt, took.candidate.handledAt, "接手时间没被清掉");
  assert.equal(r.candidate.replyDueAt, 0, "不再排回复");
  assert.equal(outCount(r), 1, "只有原来的开场白");
  r = await getC("r1Dnc");
  assert.equal(r.candidate.status, "do_not_contact");
  assert.equal(r.candidate.manualStatus, true);
  assert.equal(r.candidate.replyDueAt, 0);
  assert.equal(outCount(r), 1);
  const l = await logs();
  assert.ok(l.some((a) => a.type === "reply" && a.target === "小R1" && a.result === "skip" && /接手/.test(a.detail)), "运行记录：接手了，这次不回复");
  assert.ok(l.some((a) => a.type === "reply" && a.target === "小R2" && a.result === "skip" && /不再联系/.test(a.detail)), "运行记录：不再联系，这次不回复");
  assert.ok(!notifications.some((n) => /小R1|小R2/.test(n.title)), "人工已经管了，不再提醒");
});
test("[1 竞态] 写开场白时人工点了「不再联系」/ 改成「不合适」：不发开场白，状态保持人工改的，运行记录有 skip", async () => {
  const P = "p1g";
  await seedQualified("g1Dnc", "小G1", P, { screen: { stage: "profile", fit: "yes", score: 95, persona: "设计师" } });
  await seedQualified("g1Rej", "小G2", P);
  const res = {};
  ai.hooks["opener:小G1"] = async () => {
    res.dnc = await send({ type: "setCandidateStatus", userId: "g1Dnc", status: "do_not_contact" });
    return { message: "你好" };
  };
  ai.hooks["opener:小G2"] = async () => {
    res.rej = await send({ type: "setCandidateStatus", userId: "g1Rej", status: "screened_reject" });
    return { message: "hi" };
  };
  try {
    await startRun(settingsFor(P));
    await waitFor(() => ai.calls.includes("opener:小G1") && ai.calls.includes("opener:小G2"), 2e4, "两个人都让 AI 写了开场白");
    await waitSettled("打完招呼待命");
  } finally {
    delete ai.hooks["opener:小G1"];
    delete ai.hooks["opener:小G2"];
    await stopRun();
  }
  assert.equal(res.dnc.error, void 0, res.dnc.error);
  assert.equal(res.rej.error, void 0, res.rej.error);
  assert.ok(!sim.visits.includes("send:g1Dnc"), "不再联系就不发：" + JSON.stringify(sim.visits));
  assert.ok(!sim.visits.includes("send:g1Rej"), "改成不合适就不发");
  let r = await getC("g1Dnc");
  assert.equal(r.candidate.status, "do_not_contact");
  assert.ok(!r.candidate.greetedAt, "没有打招呼记录");
  assert.equal(outCount(r), 0);
  assert.equal(r.contacted, false);
  r = await getC("g1Rej");
  assert.equal(r.candidate.status, "screened_reject");
  assert.equal(outCount(r), 0);
  const l = await logs();
  assert.ok(l.some((a) => a.type === "greet" && a.target === "小G1" && a.result === "skip" && /不再联系/.test(a.detail)), "运行记录：不再联系，不发开场白");
  assert.ok(l.some((a) => a.type === "greet" && a.target === "小G2" && a.result === "skip" && /不合适/.test(a.detail)), "运行记录：状态变了，不发开场白");
});
test("[2 AI 写不出] 开场白：第一次 → 记 1 次、约 10 分钟后再试、不马上再选；第二次 → 需人工", async () => {
  const P = "p2g";
  await seedQualified("w2Greet", "小W1", P);
  ai.hooks["opener:小W1"] = () => "抱歉，这次写不出来";
  try {
    const t1 = Date.now();
    await startRun(settingsFor(P));
    await waitFor(async () => ((await getC("w2Greet")).candidate.writeFails || 0) >= 1, 2e4, "第一次没写出开场白");
    const t2 = Date.now();
    let c = (await getC("w2Greet")).candidate;
    assert.equal(c.writeFails, 1);
    assert.equal(c.status, "qualified", "第一次不转人工");
    assert.ok(c.greetRetryAt >= t1 + 6e5 && c.greetRetryAt <= t2 + 6e5, `约 10 分钟后再试：${(c.greetRetryAt - t2) / 6e4} 分钟`);
    const st = await waitSettled("第一次失败后待命");
    assert.equal(st.runner.phase, "idle");
    assert.match(st.runner.phaseInfo, /没写出能用的开场白/);
    assert.equal(ai.calls.filter((x) => x === "opener:小W1").length, 2, "只写了一次（一次 = 原输出 + 让它只输出 JSON 重来一遍）");
    assert.ok(!sim.visits.some((v) => v.endsWith(":w2Greet")), "没打开私信，没发消息");
    await stopRun();
    await db.update("candidates", "w2Greet", (cur) => ({ ...cur, greetRetryAt: Date.now() - 1e3 }));
    await startRun(settingsFor(P));
    await waitFor(async () => (await getC("w2Greet")).candidate.status === "needs_human", 2e4, "第二次没写出 → 需人工");
    await stopRun();
    c = (await getC("w2Greet")).candidate;
    assert.match(c.handoffReason, /连续两次没写出能用的开场白/);
    assert.equal(c.writeFails, 0);
    assert.equal(c.greetRetryAt, 0);
    assert.ok(!c.handledAt);
    assert.equal(ai.calls.filter((x) => x === "opener:小W1").length, 4);
    assert.ok(!sim.visits.includes("send:w2Greet"));
    assert.ok(notifications.some((n) => n.title === "需要人工：小W1" && /连续两次/.test(n.message)), "发了系统通知");
    const l = await logs();
    assert.ok(l.some((a) => a.type === "ai" && a.target === "小W1" && a.result === "parse_error"), "运行记录里有解析失败");
  } finally {
    delete ai.hooks["opener:小W1"];
    await stopRun();
  }
});
test("[2 AI 写不出] 回复：第一次 → 回复时间推后约 10 分钟；第二次 → 需人工", async () => {
  const P = "p2r";
  await seedChatting("w2Reply", "小W2", P);
  ai.hooks["reply:小W2"] = () => "让我想想怎么回……";
  try {
    const t1 = Date.now();
    await startRun(settingsFor(P));
    await waitFor(async () => ((await getC("w2Reply")).candidate.writeFails || 0) >= 1, 2e4, "第一次没写出回复");
    const t2 = Date.now();
    let c = (await getC("w2Reply")).candidate;
    assert.equal(c.writeFails, 1);
    assert.equal(c.status, "chatting", "第一次不转人工");
    assert.ok(c.replyDueAt >= t1 + 6e5 && c.replyDueAt <= t2 + 6e5, `回复推后约 10 分钟：${(c.replyDueAt - t2) / 6e4} 分钟`);
    const st = await waitSettled("第一次失败后待命");
    assert.equal(ai.calls.filter((x) => x === "reply:小W2").length, 2, "没有马上再写");
    assert.ok(!sim.visits.includes("send:w2Reply"));
    await stopRun();
    await db.update("candidates", "w2Reply", (cur) => ({ ...cur, replyDueAt: Date.now() - 1e3 }));
    await startRun(settingsFor(P));
    await waitFor(async () => (await getC("w2Reply")).candidate.status === "needs_human", 2e4, "第二次没写出 → 需人工");
    await stopRun();
    const r = await getC("w2Reply");
    c = r.candidate;
    assert.match(c.handoffReason, /连续两次没写出能用的回复/);
    assert.equal(c.writeFails, 0);
    assert.equal(c.replyDueAt, 0);
    assert.ok(!sim.visits.includes("send:w2Reply"));
    assert.equal(outCount(r), 1, "只有原来的开场白");
    assert.ok(notifications.some((n) => n.title === "需要人工：小W2"), "发了系统通知");
    assert.equal(st.runner.phase, "idle");
  } finally {
    delete ai.hooks["reply:小W2"];
    await stopRun();
  }
});
test("[3 达到目标] 点赞评论都关着时，有意向人数够了：不打招呼、不搜不看主页，聊天中的照样回复；待命说明、通知只发一次、goal", async () => {
  const P = "p3";
  await seed({ userId: "i3", nickname: "小I3", positionId: P, status: "interested", greetedAt: T, chatUrl: chatUrlOf("i3"), handledAt: T });
  await seedQualified("q3", "小Q3", P);
  await seed({ userId: "f3", nickname: "小F3", positionId: P, status: "found", xsecToken: "tok", source: { keyword: "关键词p3", noteId: "n3", noteToken: "nt3", noteTitle: "我的作品" } });
  await seedChatting("c3", "小C3", P);
  const reachedN = () => notifications.filter((n) => /达到目标人数/.test(n.title)).length;
  const reachedF = () => feishu.messages.filter((m) => /达到目标人数/.test(JSON.stringify(m))).length;
  const settings = settingsFor(P, { pos: { target: 1 }, like: { enabled: false }, comment: { enabled: false } });
  let st;
  try {
    await startRun(settings);
    st = await waitSettled("达到目标后待命");
  } finally {
    await stopRun();
  }
  assert.ok(sim.visits.includes("send:c3"), "聊天中的人到点照样回复：" + JSON.stringify(sim.visits));
  const c3 = await getC("c3");
  assert.equal(c3.candidate.aiRounds, 1);
  assert.equal(outCount(c3), 2);
  assert.ok(!sim.visits.includes("send:q3") && !ai.calls.includes("opener:小Q3"), "不再打招呼");
  assert.equal((await getC("q3")).candidate.status, "qualified");
  assert.ok(!sim.visits.includes("profile:f3"), "不再看主页");
  assert.ok(!sim.visits.some((v) => v.startsWith("search:")), "不再搜索");
  assert.equal((await getC("f3")).candidate.status, "found");
  assert.equal(st.runner.phase, "idle");
  assert.match(st.runner.phaseInfo, /达到目标/);
  assert.deepEqual(st.goal, { target: 1, interested: 1, reached: true, engage: false });
  assert.equal(reachedN(), 1, "发了一次系统通知");
  await waitFor(() => reachedF() === 1, 3e3, "飞书通知");
  try {
    await startRun(settings);
    st = await waitSettled("再跑一轮待命");
  } finally {
    await stopRun();
  }
  assert.match(st.runner.phaseInfo, /达到目标/);
  assert.deepEqual(sim.visits, [], "什么页面都不用开");
  await sleep(300);
  assert.equal(reachedN(), 1, "系统通知不重复");
  assert.equal(reachedF(), 1, "飞书通知不重复");
});
test("[3b 达到目标] 点赞开着时：不打招呼，但照样点赞、搜索、看主页；待命说明写明刷帖点赞评论照常", async () => {
  const P = "p3b";
  await seed({ userId: "i3b", nickname: "小I3b", positionId: P, status: "interested", greetedAt: T, chatUrl: chatUrlOf("i3b"), handledAt: T });
  await seedQualified("q3b", "小Q3b", P, { source: { keyword: "关键词p3b", noteId: "nq3b", noteToken: "t" } });
  await seed({ userId: "f3b", nickname: "小F3b", positionId: P, status: "found", xsecToken: "tok", source: { keyword: "关键词p3b", noteId: "n3b", noteToken: "nt3b", noteTitle: "作品" } });
  const settings = settingsFor(P, { pos: { target: 1 }, like: { enabled: true }, comment: { enabled: false } });
  let st;
  try {
    await startRun(settings);
    st = await waitSettled("达到目标后继续点赞");
  } finally {
    await stopRun();
  }
  assert.ok(sim.visits.includes("note:nq3b"), "照样去点赞（打开帖子）：" + JSON.stringify(sim.visits));
  assert.ok((await getC("q3b")).candidate.like, "点赞有记录");
  assert.ok(!sim.visits.includes("send:q3b") && !ai.calls.includes("opener:小Q3b"), "不再打招呼");
  assert.equal((await getC("q3b")).candidate.status, "qualified");
  assert.ok(sim.visits.includes("profile:f3b"), "照样看主页");
  assert.ok(sim.visits.includes("search:关键词p3b"), "照样搜索");
  assert.equal(st.goal.engage, true);
});
test("[4 积压] 只找人不发消息时，合适的人超过 maxBacklog 也照样搜索；全自动时按积压停", async () => {
  const P = "p4";
  await seedQualified("b4a", "小B1", P);
  await seedQualified("b4b", "小B2", P);
  const search = { ...BASE.search, maxBacklog: 1 };
  let st;
  try {
    await startRun(settingsFor(P, { search, limits: { ...BASE.limits, greetPerDay: 0 } }));
    st = await waitSettled("全自动：待命");
  } finally {
    await stopRun();
  }
  assert.equal(st.runner.phase, "idle");
  assert.ok(!sim.visits.includes("search:关键词p4"), "全自动时积压满了不搜：" + JSON.stringify(sim.visits));
  try {
    await startRun(settingsFor(P, { mode: "screen_only", search }));
    st = await waitSettled("只找人：搜完待命");
  } finally {
    await stopRun();
  }
  assert.ok(sim.visits.includes("search:关键词p4"), "只找人时不算积压：" + JSON.stringify(sim.visits));
  assert.ok(!sim.visits.some((v) => v.startsWith("send:") || v.startsWith("chat:")), "只找人不发消息");
  assert.equal(st.runner.phase, "idle");
});
test("[5 AI 用不了] 401 / 402 / 404：暂停类型 ai、原因是人话、运行记录有原文、402 发飞书、角标红色 !", async () => {
  const P = "p5";
  const cases = [
    { status: 401, raw: '{"error":{"message":"RAW401 Authentication Fails, Your api key: ****abcd is invalid","type":"authentication_error"}}', reason: /密钥/ },
    { status: 402, raw: '{"error":{"message":"RAW402 Insufficient Balance","type":"unknown_error"}}', reason: /余额不足/ },
    { status: 404, raw: '{"error":{"message":"RAW404 Model Not Exist","type":"invalid_request_error"}}', reason: /接口地址或模型名/ }
  ];
  try {
    for (const k of cases) {
      ai.hooks.plan = () => new Response(k.raw, { status: k.status, headers: { "content-type": "application/json" } });
      const fsBefore = feishu.messages.length;
      const nBefore = notifications.length;
      const logBefore = (await logs()).length;
      badge.text = null;
      badge.color = null;
      await startRun(settingsFor(P, { pos: { keywords: [] } }));
      await waitFor(async () => (await status()).runner.paused, 2e4, `${k.status} 暂停`);
      await settle();
      const st = await status();
      assert.equal(st.runner.pauseKind, "ai", `${k.status}：暂停类型`);
      assert.match(st.runner.pauseReason, k.reason, `${k.status}：${st.runner.pauseReason}`);
      assert.ok(!st.runner.pauseReason.includes("RAW"), `${k.status}：暂停原因不带接口原文`);
      assert.doesNotMatch(st.runner.pauseReason, /[{}"]|error/i, `${k.status}：暂停原因是人话`);
      assert.ok(st.runner.pauseReason.includes(String(k.status)) || k.status === 402, `${k.status}：说了是哪种错`);
      const d = describe(st);
      assert.equal(d.tone, "danger");
      assert.equal(d.title, "AI 用不了了");
      assert.equal(d.detail, st.runner.pauseReason);
      const fresh = (await logs()).slice(0, (await logs()).length - logBefore);
      const errLog = fresh.find((a) => a.type === "ai" && a.result === "error");
      assert.ok(errLog, `${k.status}：运行记录里有接口错误`);
      assert.ok(errLog.detail.includes(String(k.status)), errLog.detail);
      assert.ok(errLog.detail.includes(`RAW${k.status}`), `${k.status}：运行记录里有接口原文：${errLog.detail}`);
      assert.ok(fresh.some((a) => a.type === "pause" && a.result === "ai" && a.detail === st.runner.pauseReason), "运行记录里有暂停");
      await waitFor(() => badge.text === "!", 3e3, `${k.status}：角标`);
      assert.equal(badge.color, "#d93025", "红色");
      if (k.status === 402) {
        await waitFor(() => feishu.messages.slice(fsBefore).some((m) => /余额不足/.test(JSON.stringify(m))), 3e3, "402 发飞书通知");
        assert.ok(!feishu.messages.slice(fsBefore).some((m) => /RAW402/.test(JSON.stringify(m))), "飞书通知里也不带接口原文");
      }
      await waitFor(() => notifications.slice(nBefore).some((n) => /AI 用不了了/.test(n.title)), 3e3, `${k.status}：发了系统通知`);
    }
  } finally {
    delete ai.hooks.plan;
    await stopRun();
  }
});
test("[6 保存设置] 下班时间照样找人（找人 24 小时）；「待命中」时保存设置：等待时间清零，马上重新开始干活", async () => {
  const P = "p6";
  assert.equal(inWorkHours(new Date(), PAST_HOURS), false, "前提：现在不在这个工作时间里");
  try {
    await startRun(settingsFor(P, { workHours: PAST_HOURS }));
    await waitFor(() => sim.visits.includes("search:关键词p6"), 8e3, "下班时间照样搜人");
    let st = await waitSettled("搜完待命");
    assert.notEqual(st.runner.phase, "offhours", "不会因为下班整个停下");
    assert.ok(!sim.visits.some((v) => v.startsWith("send:") || v.startsWith("chat:")), "下班不打招呼、不看会话");
    await stopRun();
    await startRun(settingsFor(P));
    st = await waitSettled("搜完待命");
    assert.equal(st.runner.phase, "idle");
    const idleNextAt = st.runner.nextAt;
    assert.ok(idleNextAt > Date.now());
    await send({ type: "saveSettings", settings: settingsFor(P, { pos: { keywords: ["关键词p6", "关键词p6新"] } }) });
    assert.notEqual((await status()).runner.nextAt, idleNextAt, "待命的等待时间清掉了");
    await waitFor(() => sim.visits.includes("search:关键词p6新"), 8e3, "保存设置后马上搜新加的词");
  } finally {
    await stopRun();
  }
});
test("[6 保存设置] 防风控的间隔（wait / rest）中保存设置：不清等待时间", async () => {
  const PACES = {
    wait: { restEvery: 0, opDelayMin: 3600, opDelayMax: 3600 },
    rest: { restEvery: 1, restMin: 3600, restMax: 3600, opDelayMin: 10, opDelayMax: 10 }
  };
  for (const [phase, pace] of Object.entries(PACES)) {
    const P = "p6" + phase;
    const settings = settingsFor(P, { pace, pos: { keywords: [`关键词${P}一`, `关键词${P}二`] } });
    try {
      await startRun(settings);
      const st = await waitSettled(phase);
      assert.equal(st.runner.phase, phase);
      assert.ok(sim.visits.includes(`search:关键词${P}一`));
      const nextAt = st.runner.nextAt;
      assert.ok(nextAt - Date.now() > 30 * 6e4, `${phase}：等很久`);
      const nick = "小W6" + phase;
      await seed({ userId: "w6" + phase, nickname: nick, positionId: P, status: "found", profile: { nickname: "x" } });
      await send({ type: "saveSettings", settings });
      const after = await status();
      assert.equal(after.runner.nextAt, nextAt, `${phase}：等待时间不变`);
      assert.equal(after.runner.phase, phase);
      await sleep(1e3);
      assert.ok(!ai.calls.includes("screen:" + nick), `${phase}：保存设置没有把主循环提前叫起来：` + JSON.stringify(ai.calls.slice(-5)));
      assert.equal((await getC("w6" + phase)).candidate.status, "found");
      assert.ok(!sim.visits.includes(`search:关键词${P}二`), `${phase}：没有提前做下一个页面操作`);
    } finally {
      await stopRun();
    }
  }
});
test("[7 工作时间] 全角冒号、全角数字、点号都规范成 HH:MM；乱写的退回默认值；normTime", () => {
  const wh = (start, end) => normalizeSettings({ workHours: { start, end } }).workHours;
  assert.deepEqual([wh("21：00", "9.30").start, wh("21：00", "9.30").end], ["21:00", "09:30"]);
  assert.equal(wh("２１:００", "").start, "21:00");
  assert.equal(wh("２１：００", "").start, "21:00");
  assert.equal(wh("", "9.30").end, "09:30");
  assert.equal(wh("", "８．３０").end, "08:30");
  assert.equal(wh("", "9。30").end, "09:30");
  assert.equal(wh(" 7:05 ", "").start, "07:05");
  assert.equal(normalizeSettings({ feishu: { reportTime: "１９：４５" } }).feishu.reportTime, "19:45", "日报时间也一样");
  for (const bad of ["abc", "25:00", "9:60", "9", "930", "９点半", null, void 0, ""]) {
    assert.equal(wh(bad, bad).start, "00:00", `开始 ${bad}`);
    assert.equal(wh(bad, bad).end, "00:00", `结束 ${bad}`);
  }
  assert.equal(normTime("２１：００"), "21:00");
  assert.equal(normTime("２１:００"), "21:00");
  assert.equal(normTime(" 9.30 "), "9:30");
  assert.equal(normTime("9。30"), "9:30");
  assert.equal(normTime("８．３０"), "8:30");
  assert.equal(normTime("09:30"), "09:30");
  assert.equal(normTime(null), "");
  assert.equal(normTime(void 0), "");
  assert.equal(normTime("abc"), "abc", "只换字符，不做校验");
});
test("[8 暂停] 已经因为验证码暂停时再点「暂停」：暂停类型仍是验证码", async () => {
  const P = "p8";
  sim.block = { match: /search_result/, result: { kind: "verify", reason: "小红书弹出了验证码" } };
  try {
    await startRun(settingsFor(P));
    await waitFor(async () => (await status()).runner.pauseKind === "verify", 2e4, "验证码暂停");
    await settle();
    const r = await send({ type: "pause" });
    assert.equal(r.error, void 0, r.error);
    const st = await status();
    assert.equal(st.runner.paused, true);
    assert.equal(st.runner.pauseKind, "verify", "没被改成手动暂停");
    assert.equal(st.runner.pauseReason, "小红书弹出了验证码");
    assert.equal(describe(st).title, "小红书要求验证");
    assert.match(describe(st).detail, /我处理好了，继续/);
  } finally {
    sim.block = null;
    await stopRun();
  }
});
test("[9 状态文字] 没运行时按设置给不同说明；AI 暂停是红色；搜索时只有一层书名号", () => {
  const idle = { running: false, paused: false, phase: "idle", phaseInfo: "", nextAt: 0 };
  const base = { runner: idle, configProblem: "", aiOn: true, mode: "auto" };
  const dConfig = describe({ ...base, configProblem: "请先在设置页填写「你想找谁、想说什么」", aiOn: false });
  const dNoAi = describe({ ...base, aiOn: false });
  const dScreen = describe({ ...base, mode: "screen_only" });
  const dAuto = describe(base);
  for (const d2 of [dConfig, dNoAi, dScreen, dAuto]) {
    assert.equal(d2.tone, "idle");
    assert.equal(d2.title, "没在运行");
  }
  assert.match(dConfig.detail, /设置还没填好/, "设置有问题优先说设置");
  assert.match(dNoAi.detail, /搜索词收集名单/);
  assert.doesNotMatch(dNoAi.detail, /打招呼/);
  assert.match(dScreen.detail, /不发私信/);
  assert.doesNotMatch(dScreen.detail, /打招呼/);
  assert.match(dAuto.detail, /打招呼/);
  assert.match(dAuto.detail, /回复/);
  assert.equal(new Set([dConfig, dNoAi, dScreen, dAuto].map((d2) => d2.detail)).size, 4, "四种说明都不一样");
  let d = describe({ runner: { running: true, paused: true, pauseKind: "ai", pauseReason: "AI 账户余额不足，请到 AI 服务商的网站充值后再点「继续」" } });
  assert.equal(d.tone, "danger");
  assert.equal(d.title, "AI 用不了了");
  assert.match(d.detail, /余额不足/);
  d = describe({ runner: { running: true, paused: true, pauseKind: "ai", pauseReason: "" } });
  assert.equal(d.tone, "danger");
  assert.ok(d.detail, "没有原因时也给一句提示");
  assert.equal(describe({ runner: { running: true, paused: true, pauseKind: "config", pauseReason: "x" } }).tone, "warn");
  d = describe({ runner: { running: true, paused: false, phase: "search", phaseInfo: "求职 设计", nextAt: 0 } });
  assert.equal(d.tone, "run");
  assert.equal(d.detail, "搜索「求职 设计」");
  assert.equal(d.text, "正在工作：搜索「求职 设计」");
});
test("[9 状态文字] 后台真的在搜索时：状态文字是「搜索「关键词」」，没有双层书名号、空括号", async () => {
  const P = "p9";
  sim.searchRunners = [];
  try {
    await startRun(settingsFor(P, { pos: { keywords: ["求职 设计 p9"] } }));
    await waitFor(() => sim.searchRunners.some((x) => x.kw === "求职 设计 p9"), 2e4, "搜索");
  } finally {
    await stopRun();
  }
  const { runner } = sim.searchRunners.find((x) => x.kw === "求职 设计 p9");
  assert.equal(runner.phase, "search");
  const d = describe({ runner, workHours: ALL_DAY });
  assert.equal(d.detail, "搜索「求职 设计 p9」");
  assert.doesNotMatch(d.text, /「「|」」|「」|（）|\(\)/);
});
test("[10 mdSafe] < > [ ] ( ) 换成全角，* _ ~ ` # | \\ 去掉", () => {
  const { mdSafe } = bg;
  assert.equal(typeof mdSafe, "function", "background.js 导出了 mdSafe");
  const at = mdSafe('<at user_id="all">所有人</at>');
  assert.ok(at.startsWith("＜at user") && at.endsWith("＞所有人＜/at＞"), at);
  assert.doesNotMatch(at, /[<>_]/, "飞书 lark_md 不会当成 @所有人");
  assert.equal(mdSafe("[点我](https://evil.example)"), "［点我］（https://evil.example）");
  assert.equal(mdSafe("<>[]()"), "＜＞［］（）");
  const stripped = mdSafe("**粗**_斜_~删~`code`#标签 a|b c\\d");
  assert.doesNotMatch(stripped, /[*_~`#|\\]/);
  for (const w of ["粗", "斜", "删", "code", "标签", "a", "b", "c", "d"]) assert.ok(stripped.includes(w), `保留文字「${w}」：${stripped}`);
  const all = mdSafe("<>[]()*_~`#|\\");
  assert.doesNotMatch(all, /[<>[\]()*_~`#|\\]/);
  assert.equal(all.replace(/\s/g, ""), "＜＞［］（）");
  assert.equal(mdSafe("你好，对方想了解我们是做什么的。"), "你好，对方想了解我们是做什么的。");
  assert.equal(mdSafe(null), "");
  assert.equal(mdSafe(void 0), "");
  assert.equal(mdSafe(123), "123");
});
test("[11 打招呼前检查] 库里已经有对方发来的消息 / 结果不确定的消息：转需人工、清接手时间、发通知、带私信链接，之后算联系过", async () => {
  const P = "p11";
  await seedQualified("x11in", "小X1", P, { handledAt: T });
  await db.add("messages", { userId: "x11in", direction: "in", text: "你好呀", at: T, by: "unknown", sendState: "received" });
  await seedQualified("x11unk", "小X2", P, { screen: { stage: "profile", fit: "yes", score: 80, persona: "设计师" } });
  await db.add("messages", { userId: "x11unk", direction: "out", text: "你好", at: T, by: "ai", sendState: "unknown", kind: "greet" });
  assert.equal((await getC("x11in")).contacted, false, "前提：只有对方发来的消息，还不算联系过");
  try {
    await startRun(settingsFor(P));
    await waitFor(async () => (await getC("x11in")).candidate.status === "needs_human" && (await getC("x11unk")).candidate.status === "needs_human", 2e4, "两人都转人工");
  } finally {
    await stopRun();
  }
  for (const [uid, nick, why] of [["x11in", "小X1", /对方已经发过消息/], ["x11unk", "小X2", /结果不确定/]]) {
    const r = await getC(uid);
    const c = r.candidate;
    assert.match(c.handoffReason, why, uid);
    assert.equal(c.handledAt, 0, `${uid}：接手时间清零`);
    assert.equal(c.chatUrl, chatUrlOf(uid), `${uid}：带上私信链接`);
    assert.equal(r.contacted, true, `${uid}：之后算联系过`);
    assert.ok(notifications.some((n) => n.title === `需要人工：${nick}` && why.test(n.message)), `${uid}：发了系统通知`);
    assert.ok(!ai.calls.includes(`opener:${nick}`), `${uid}：没让 AI 写开场白`);
    assert.ok(!sim.visits.includes("chat:" + uid) && !sim.visits.includes("send:" + uid), `${uid}：没打开私信`);
    const s = await send({ type: "setCandidateStatus", userId: uid, status: "qualified" });
    assert.match(s.error || "", /已经给这个人发过消息/, `${uid}：不能再标为合适`);
    assert.equal((await getC(uid)).candidate.status, "needs_human");
  }
  const w = await send({ type: "listCandidates", waiting: true });
  assert.ok(["x11in", "x11unk"].every((u) => w.items.some((c) => c.userId === u)), "出现在等你处理里");
  const l = await logs();
  assert.ok(l.some((a) => a.type === "greet" && a.target === "小X1" && a.result === "skip"));
});
