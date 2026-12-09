import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { configProblem, normalizeSettings } from "../extension/lib/util.js";
import { inWorkHours } from "../extension/lib/rules.js";
const realNow = Date.now;
const t0 = realNow();
Date.now = () => t0 + (realNow() - t0) * 60;
const ME = "me0000000000000000000000";
const PROFILES = {
  uF: { nickname: "小F", redId: "6", ipLocation: "广东", desc: "平面设计", fans: "10", follows: "1", interaction: "0", posted: 1, tags: [], fstatus: "none", notes: [] }
};
const SEARCH = { 关键词W: [] };
const sim = { visits: [], chats: {} };
const chatKey = (url) => new URL(url).searchParams.get("openUid") || "";
function fakeExec(tab, name, args) {
  const url = new URL(tab.url);
  switch (name) {
    case "pageProbe":
      return { url: tab.url, hasState: true, loggedIn: true, me: { userId: ME, nickname: "测试账号" } };
    case "pageDetectBlock":
      return null;
    case "pageSearchState": {
      const kw = url.searchParams.get("keyword");
      return SEARCH[kw] ? { ready: true, keyword: kw, count: SEARCH[kw].length, sortedNewest: true } : { notReady: true };
    }
    case "pageSearchSortNewest":
      return { ok: true };
    case "pageSearchScroll":
      return { count: 0, loaded: 0 };
    case "pageReadSearchNotes": {
      const kw = url.searchParams.get("keyword");
      sim.visits.push("search:" + kw);
      return SEARCH[kw];
    }
    case "pageReadNote":
      sim.visits.push("note:" + args[0]);
      return { ok: false, gone: true, reason: "帖子不见了" };
    case "pageReadProfile": {
      const uid = args[0];
      sim.visits.push("profile:" + uid);
      return PROFILES[uid] ? { ok: true, profile: PROFILES[uid] } : { ok: false, gone: true, reason: "用户不存在" };
    }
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
const ai = { calls: [] };
const feishu = { messages: [] };
const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
const REPLY = {
  小R: { message: "好的，我先整理一下情况再跟你说", intent: "interested", handoff: false, summary: "对方想了解我们是做什么的", nextStep: "约时间聊聊" }
};
globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  if (u.host === "ai.test") {
    const body = JSON.parse(init.body);
    const prompt = body.messages.map((m) => m.content).join("\n");
    const nick = (prompt.match(/昵称：(.*)/) || [])[1];
    let out;
    if (/第一条私信/.test(prompt)) {
      ai.calls.push("opener:" + nick);
      out = { message: "你好" };
    } else if (/替用户回复/.test(prompt)) {
      ai.calls.push("reply:" + nick);
      out = REPLY[nick] || { message: "在的", intent: "undecided", handoff: false, summary: "", nextStep: "" };
    } else if (/生成 3/.test(prompt)) {
      ai.calls.push("plan");
      out = { keywords: ["关键词W"] };
    } else {
      ai.calls.push("screen:" + nick);
      out = { fit: "no", score: 10, reasons: ["不相关"], risks: [], persona: "不相关的人" };
    }
    return json({ choices: [{ message: { content: JSON.stringify(out) } }] });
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
const store = {};
let onMessage = null;
const tabs = new Map();
let nextTabId = 100;
const notifications = [];
const downloads = new Map();
let nextDownloadId = 1;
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
    download: async ({ filename }) => {
      const id = nextDownloadId++;
      downloads.set(id, { id, filename: "/Users/test/Downloads/" + filename, state: "complete", exists: true });
      return id;
    },
    search: async (q) => [...downloads.values()].filter((d) => (q.id == null || d.id === q.id) && (q.filename == null || d.filename === q.filename)),
    erase: async ({ id }) => {
      downloads.delete(id);
      return [id];
    },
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
  console.log("log", JSON.stringify(log.items.slice(0, 10).map((a) => [a.type, a.result, a.detail])));
  throw new Error("等待超时：" + what);
}
await import("../extension/background.js");
const { db } = await import("../extension/lib/db.js");
const getC = async (userId) => await send({ type: "getCandidate", userId });
const ids = (items) => items.map((c) => c.userId).sort();
const startOfToday = (() => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
})();
test("configProblem：需求停用、配了 AI 没写需求、没配 AI 也没关键词、正常", () => {
  const AI = { screen: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", apiKey: "sk-1" } };
  const NO_AI = { screen: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", apiKey: "" } };
  const pos = (p) => ({ id: "p", prompt: "", keywords: [], enabled: true, ...p });
  assert.match(configProblem(normalizeSettings({ ai: AI, positions: [pos({ prompt: "找设计师", enabled: false })] })), /停用/);
  assert.match(configProblem(normalizeSettings({ ai: AI, positions: [] })), /停用/);
  const noPrompt = configProblem(normalizeSettings({ ai: AI, positions: [pos({ keywords: ["求职 设计"] })] }));
  assert.match(noPrompt, /你想找谁/);
  const noKw = configProblem(normalizeSettings({ ai: NO_AI, positions: [pos({ prompt: "找设计师" })] }));
  assert.match(noKw, /密钥/);
  assert.match(noKw, /搜索(关键)?词/);
  assert.equal(configProblem(normalizeSettings({ ai: AI, positions: [pos({ prompt: "找设计师" })] })), "", "配了 AI，写了需求");
  assert.equal(configProblem(normalizeSettings({ ai: NO_AI, positions: [pos({ keywords: ["求职 设计"] })] })), "", "没配 AI，但填了关键词（只收集）");
  assert.equal(
    configProblem(normalizeSettings({ ai: { screen: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:32b", apiKey: "" } }, positions: [pos({ prompt: "找设计师" })] })),
    "",
    "本机模型不用密钥，也算配了 AI"
  );
  assert.match(configProblem(normalizeSettings({ ai: AI, positions: [pos({ id: "a", prompt: "找设计师", enabled: false }), pos({ id: "b", keywords: ["k"] })] })), /你想找谁/);
});
test("新手保护：全新安装默认开启，不能从弹窗开自动私信", async () => {
  const { settings } = await send({ type: "getSettings" });
  assert.equal(settings.novice.enabled, true);
  assert.equal(settings.mode, "screen_only");
  assert.equal(settings.limits.replyPerDay, 0);
  const r = await send({ type: "setSwitches", greet: true });
  assert.match(r.error, /新手保护/);
});
const H = "pH";
const T = Date.now() - 36e5;
async function seed(c) {
  await db.put("candidates", { nickname: c.userId, positionId: H, createdAt: T, updatedAt: T, statusAt: T, ...c });
}
async function seedMsg(userId, sendState, direction = "out") {
  await db.add("messages", { userId, direction, text: "你好", at: T, by: "ai", sendState, kind: "greet" });
}
test("准备数据：各种状态的人", async () => {
  const chat = (uid) => `https://www.xiaohongshu.com/chat?openUid=${uid}`;
  await seed({ userId: "hNeed", status: "needs_human", greetedAt: T, chatUrl: chat("hNeed"), handoffReason: "对方问薪资", handledAt: 0, lastInboundAt: Date.now() });
  await seed({ userId: "hNeed2", status: "needs_human", chatUrl: chat("hNeed2"), handoffReason: "发送结果不确定" });
  await seed({ userId: "hInt", status: "interested", greetedAt: T, chatUrl: chat("hInt"), handoffReason: "对方有意向", handledAt: 0, lastInboundAt: Date.now() });
  await seed({ userId: "hIntDone", status: "interested", greetedAt: T, chatUrl: chat("hIntDone"), handledAt: T, lastInboundAt: startOfToday - 36e5 });
  await seed({ userId: "hHuman", status: "human_took_over", greetedAt: T, chatUrl: chat("hHuman"), handledAt: T });
  await seed({ userId: "hChat", status: "chatting", greetedAt: T, chatUrl: chat("hChat"), needsCheck: true, replyDueAt: Date.now() + 6e5 });
  await seed({ userId: "hChat2", status: "chatting", greetedAt: T, chatUrl: chat("hChat2") });
  await seed({ userId: "hFound", status: "found", source: { keyword: "k", noteTitle: "作品集" } });
  await seed({ userId: "hMaybe", status: "maybe", screen: { stage: "profile", fit: "maybe", score: 50, persona: "p" }, profile: { desc: "x" } });
  await seed({ userId: "hSending", status: "qualified" });
  await seedMsg("hSending", "sending");
  await seed({ userId: "hSent", status: "qualified" });
  await seedMsg("hSent", "sent");
  await seed({ userId: "hUnknown", status: "qualified" });
  await seedMsg("hUnknown", "unknown");
  await seed({ userId: "hFailed", status: "qualified" });
  await seedMsg("hFailed", "failed");
  await seed({ userId: "hInOnly", status: "maybe" });
  await seedMsg("hInOnly", "received", "in");
  for (const [uid, want] of [
    ["hNeed", true],
    ["hNeed2", true],
    ["hChat", true],
    ["hSending", true],
    ["hSent", true],
    ["hUnknown", true],
    ["hFound", false],
    ["hMaybe", false],
    ["hFailed", false],
    ["hInOnly", false]
  ]) {
    assert.equal((await getC(uid)).contacted, want, `${uid} 联系过：${want}`);
  }
});
test("状态快照：等你处理 = 需人工 + 有意向且没接手；今天回复你的人按 lastInboundAt 是今天算", async () => {
  const st = await send({ type: "status" });
  assert.equal(st.waiting, 3, "hNeed、hNeed2、hInt");
  assert.equal(st.counters.replied, 2, "hNeed、hInt 今天回复过；hIntDone 是昨天");
  assert.equal(st.counts.needs_human, 2);
  assert.equal(st.counts.interested, 2);
  assert.equal(st.counts.chatting, 2);
  assert.equal(st.counts.qualified, 4);
});
test("候选人列表：statuses 按多个状态筛，waiting 只要等你处理的", async () => {
  let r = await send({ type: "listCandidates", statuses: ["needs_human", "interested"] });
  assert.deepEqual(ids(r.items), ["hInt", "hIntDone", "hNeed", "hNeed2"]);
  assert.equal(r.total, 4);
  r = await send({ type: "listCandidates", waiting: true });
  assert.deepEqual(ids(r.items), ["hInt", "hNeed", "hNeed2"], "已接手的有意向（hIntDone）不算");
  assert.equal(r.total, 3);
  r = await send({ type: "listCandidates", statuses: ["interested"], waiting: true });
  assert.deepEqual(ids(r.items), ["hInt"]);
  r = await send({ type: "listCandidates", statuses: ["found", "maybe"] });
  assert.deepEqual(ids(r.items), ["hFound", "hInOnly", "hMaybe"]);
  const all = await send({ type: "listCandidates" });
  r = await send({ type: "listCandidates", statuses: [] });
  assert.equal(r.total, all.total);
  assert.equal(all.total, 14);
  r = await send({ type: "listCandidates", status: "chatting" });
  assert.deepEqual(ids(r.items), ["hChat", "hChat2"]);
  r = await send({ type: "listCandidates", statuses: ["needs_human", "interested"], q: "hneed2" });
  assert.deepEqual(ids(r.items), ["hNeed2"]);
});
test("我来接手：需人工 / 聊天中 → 人工已接手；有意向保持有意向；都记下接手时间，从等你处理里拿掉", async () => {
  let r = await send({ type: "takeOver", userId: "hNeed" });
  assert.equal(r.error, void 0, r.error);
  let c = (await getC("hNeed")).candidate;
  assert.equal(c.status, "human_took_over");
  assert.ok(c.handledAt > 0);
  r = await send({ type: "takeOver", userId: "hChat" });
  assert.equal(r.error, void 0, r.error);
  c = (await getC("hChat")).candidate;
  assert.equal(c.status, "human_took_over");
  assert.ok(c.handledAt > 0);
  assert.equal(c.needsCheck, false, "不再去看他的私信");
  assert.equal(c.replyDueAt, 0, "不再回复他");
  r = await send({ type: "takeOver", userId: "hInt" });
  assert.equal(r.error, void 0, r.error);
  c = (await getC("hInt")).candidate;
  assert.equal(c.status, "interested", "有意向的人保留有意向（目标人数按有意向算）");
  assert.ok(c.handledAt > 0);
  r = await send({ type: "takeOver", userId: "hUnknown" });
  assert.equal(r.error, void 0, r.error);
  assert.equal((await getC("hUnknown")).candidate.status, "human_took_over");
  r = await send({ type: "takeOver", userId: "hFound" });
  assert.match(r.error || "", /还没给这个人发过消息/);
  c = (await getC("hFound")).candidate;
  assert.equal(c.status, "found");
  assert.ok(!c.handledAt);
  r = await send({ type: "takeOver", userId: "hFailed" });
  assert.match(r.error || "", /还没给这个人发过消息/, "只有发送失败的消息不算联系过");
  await seed({ userId: "hNeedNoMsg", status: "needs_human", handoffReason: "AI 写的开场白没过规则检查" });
  r = await send({ type: "takeOver", userId: "hNeedNoMsg" });
  assert.equal(r.error, void 0, r.error);
  c = (await getC("hNeedNoMsg")).candidate;
  assert.equal(c.status, "human_took_over");
  assert.ok(c.handledAt > 0);
  r = await send({ type: "takeOver", userId: "nobody" });
  assert.match(r.error || "", /不存在/);
  const st = await send({ type: "status" });
  assert.equal(st.waiting, 1, "只剩 hNeed2");
  r = await send({ type: "listCandidates", waiting: true });
  assert.deepEqual(ids(r.items), ["hNeed2"]);
  const log = await send({ type: "log", limit: 50 });
  assert.ok(log.items.some((a) => a.result === "human_took_over" && a.target === "hInt"), "记一条「我来接手」日志");
});
test("改状态：联系过的人只能改成不再联系；没联系过的人四种都能改", async () => {
  for (const uid of ["hChat2", "hNeed2", "hSending", "hSent", "hUnknown", "hIntDone"]) {
    for (const status of ["qualified", "maybe", "screened_reject"]) {
      const before = (await getC(uid)).candidate.status;
      const r2 = await send({ type: "setCandidateStatus", userId: uid, status });
      assert.match(r2.error || "", /已经给这个人发过消息/, `${uid} 不能改成 ${status}`);
      assert.equal((await getC(uid)).candidate.status, before, "报错时状态不变");
    }
  }
  assert.equal((await getC("hUnknown")).candidate.status, "human_took_over");
  let r = await send({ type: "setCandidateStatus", userId: "hChat2", status: "do_not_contact" });
  assert.equal(r.error, void 0, r.error);
  let c = (await getC("hChat2")).candidate;
  assert.equal(c.status, "do_not_contact");
  assert.equal(c.manualStatus, true);
  assert.equal(c.needsCheck, false);
  assert.equal(c.replyDueAt, 0);
  r = await send({ type: "setCandidateStatus", userId: "hSending", status: "do_not_contact" });
  assert.equal(r.error, void 0, r.error);
  assert.equal((await getC("hSending")).candidate.status, "do_not_contact");
  for (const status of ["qualified", "maybe", "screened_reject", "do_not_contact", "qualified"]) {
    r = await send({ type: "setCandidateStatus", userId: "hFound", status });
    assert.equal(r.error, void 0, `hFound 改成 ${status}：${r.error}`);
    c = (await getC("hFound")).candidate;
    assert.equal(c.status, status);
    assert.equal(c.manualStatus, true);
  }
  r = await send({ type: "setCandidateStatus", userId: "hFailed", status: "maybe" });
  assert.equal(r.error, void 0, "只有发送失败的消息不算联系过：" + r.error);
  assert.equal((await getC("hFailed")).candidate.status, "maybe");
  r = await send({ type: "setCandidateStatus", userId: "hInOnly", status: "screened_reject" });
  assert.equal(r.error, void 0, r.error);
  r = await send({ type: "setCandidateStatus", userId: "hMaybe", status: "greeted" });
  assert.match(r.error || "", /不能手动改成这个状态/);
  r = await send({ type: "setCandidateStatus", userId: "hMaybe", status: "human_took_over" });
  assert.match(r.error || "", /不能手动改成这个状态/, "接手要用 takeOver");
  r = await send({ type: "setCandidateStatus", userId: "nobody", status: "maybe" });
  assert.match(r.error || "", /不存在/);
});
test("让 AI 重新判断：联系过的人报错，没联系过的人回到待筛选", async () => {
  for (const uid of ["hChat2", "hNeed2", "hSent", "hUnknown"]) {
    const before = (await getC(uid)).candidate.status;
    const r2 = await send({ type: "rescreen", userId: uid });
    assert.match(r2.error || "", /已经给这个人发过消息/, uid);
    assert.equal((await getC(uid)).candidate.status, before);
  }
  const r = await send({ type: "rescreen", userId: "hMaybe" });
  assert.equal(r.error, void 0, r.error);
  const c = (await getC("hMaybe")).candidate;
  assert.equal(c.status, "found");
  assert.equal(c.screen, void 0, "旧的判断清掉");
  assert.match((await send({ type: "rescreen", userId: "nobody" })).error || "", /不存在/);
});
const W = "pW";
const pad = (n) => String(n).padStart(2, "0");
const hhmm = (min) => {
  const m = (min % 1440 + 1440) % 1440;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
};
const nowReal = new Date();
const nowMin = nowReal.getHours() * 60 + nowReal.getMinutes();
const PAST_HOURS = { start: hhmm(nowMin - 180), end: hhmm(nowMin - 120), browseOutside: true };
const RUN_SETTINGS = {
  mode: "auto",
  positions: [{ id: W, prompt: "找设计师，打个招呼", keywords: ["关键词W"], enabled: true, target: 0 }],
  ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" } },
  feishu: { appId: "a", appSecret: "s", notifyType: "chat_id", notifyId: "oc_x" },
  local: { enabled: false },
  limits: { profilePerDay: 10, greetPerDay: 10, searchPerDay: 10 },
  search: { minPool: 5, prescreen: false, readSourceNote: false, researchHours: 12 },
  pace: { restEvery: 0, opDelayMin: 10, opDelayMax: 10 },
  replyDelay: { min: 0, max: 0 },
  maxAiRounds: 3,
  inboxCheck: { start: "00:00", end: "00:00", min: 60, max: 60 }
};
let offHoursIdleInfo = "";
let uRAfterReply = null;
test("准备数据：等着打招呼、等着回复、私信有变化、待筛选的人", async () => {
  assert.equal(inWorkHours(new Date(), PAST_HOURS), false, "前提：现在不在这个工作时间里");
  const chat = (uid) => `https://www.xiaohongshu.com/chat?openUid=${uid}`;
  await seed({ userId: "uQ", nickname: "小Q", positionId: W, status: "qualified", screen: { stage: "profile", fit: "yes", score: 90, persona: "设计师" } });
  await seed({ userId: "uR", nickname: "小R", positionId: W, status: "chatting", greetedAt: T, chatUrl: chat("uR"), replyDueAt: 1, aiRounds: 0, lastInboundAt: T });
  await db.add("messages", { userId: "uR", direction: "out", text: "你好", at: T, by: "ai", sendState: "sent", kind: "greet" });
  sim.chats.uR = [{ remoteId: "uR.1", direction: "out", text: "你好" }, { remoteId: "uR.2", direction: "in", text: "你好，你们是做什么的？" }];
  await seed({ userId: "uS", nickname: "小S", positionId: W, status: "greeted", greetedAt: T, chatUrl: chat("uS"), needsCheck: true });
  await db.add("messages", { userId: "uS", direction: "out", text: "hi", at: T, by: "ai", sendState: "sent", kind: "greet" });
  sim.chats.uS = [{ remoteId: "uS.1", direction: "out", text: "hi" }];
  await seed({ userId: "uF", nickname: "小F", positionId: W, status: "found", xsecToken: "tok", source: { keyword: "关键词W", noteId: "nF", noteToken: "ntF", noteTitle: "我的作品" } });
});
test("下班时间（打开了「下班时间也搜人、看主页」）：只搜索、看主页，不打招呼、不回复、不看私信", async () => {
  await send({ type: "saveSettings", settings: { ...RUN_SETTINGS, workHours: PAST_HOURS } });
  const before = await send({ type: "status" });
  assert.equal(before.configProblem, "");
  sim.visits = [];
  await send({ type: "start" });
  await waitFor(async () => {
    const st2 = await send({ type: "status" });
    return st2.counters.search >= 1 && st2.runner.phase === "idle";
  }, 3e4, "看完主页、搜完关键词");
  const st = await send({ type: "status" });
  assert.equal(st.runner.paused, false, st.runner.pauseReason);
  assert.ok(sim.visits.includes("profile:uF"), "看了待筛选的人的主页");
  assert.ok(sim.visits.includes("search:关键词W"), "搜索了关键词");
  assert.deepEqual(sim.visits.filter((v) => /^(send|chat|inbox)/.test(v)), [], "没有打开私信、没有发消息");
  assert.equal(st.counters.greet || 0, 0);
  assert.equal(st.counters.reply || 0, 0);
  assert.ok(!ai.calls.some((x) => /^(opener|reply)/.test(x)), "没有让 AI 写开场白或回复");
  assert.ok(ai.calls.includes("screen:小F"), "AI 判断照常做");
  assert.equal((await getC("uQ")).candidate.status, "qualified", "合适的人还在等打招呼");
  const r = await getC("uR");
  assert.equal(r.candidate.status, "chatting");
  assert.equal(r.messages.length, 1, "没有新消息");
  assert.equal((await getC("uS")).candidate.needsCheck, true, "有变化的会话留到上班再看");
  offHoursIdleInfo = st.runner.phaseInfo || "";
  await send({ type: "stop" });
});
test("下班时间待命时，说明打招呼和回复要等上班", () => {
  assert.match(offHoursIdleInfo, /下班/, "现在显示的是：" + offHoursIdleInfo);
});
test("上班时间：到点回复；AI 判断有意向并发了回复 → 有意向、原因「对方有意向」、等你处理、发通知；也会打招呼", async () => {
  const waitingBefore = (await send({ type: "status" })).waiting;
  await send({ type: "saveSettings", settings: { ...RUN_SETTINGS, workHours: { start: "00:00", end: "00:00", browseOutside: true } } });
  sim.visits = [];
  await send({ type: "start" });
  await waitFor(async () => (await getC("uR")).candidate.status === "interested", 3e4, "uR 有意向");
  const r = await getC("uR");
  const c = r.candidate;
  uRAfterReply = c;
  assert.equal(c.handoffReason, "对方有意向");
  assert.ok(!c.handledAt, "还没人接手");
  assert.equal(c.aiRounds, 1);
  assert.equal(c.summary, "对方想了解我们是做什么的");
  assert.equal(c.nextStep, "约时间聊聊");
  assert.equal(c.replyDueAt, 0);
  const out = r.messages.filter((m) => m.direction === "out");
  assert.equal(out.length, 2, "开场白 + 一条回复");
  assert.equal(out[1].text, "好的，我先整理一下情况再跟你说");
  assert.equal(out[1].sendState, "sent");
  assert.equal(out[1].kind, "reply");
  assert.ok(sim.visits.includes("send:uR"));
  const n = notifications.find((x) => x.title === "有意向：小R");
  assert.ok(n, "发了系统通知：" + JSON.stringify(notifications));
  assert.equal(n.message, "对方想了解我们是做什么的");
  await waitFor(() => feishu.messages.some((m) => /有意向：小R/.test(JSON.stringify(m))), 5e3, "飞书通知");
  const st = await send({ type: "status" });
  assert.equal(st.waiting, waitingBefore + 1);
  assert.ok((await send({ type: "listCandidates", waiting: true })).items.some((x) => x.userId === "uR"));
  assert.ok(st.counters.reply >= 1, "AI 回复条数");
  await waitFor(async () => (await getC("uQ")).candidate.status === "greeted", 3e4, "给 uQ 打招呼");
  assert.equal((await getC("uQ")).messages.filter((m) => m.direction === "out").length, 1);
  await send({ type: "stop" });
  const t = await send({ type: "takeOver", userId: "uR" });
  assert.equal(t.error, void 0, t.error);
  assert.equal((await getC("uR")).candidate.status, "interested");
  assert.equal((await send({ type: "status" })).waiting, waitingBefore);
});
test("到点回复时读到对方的新消息，要更新「对方：…」和最近回复时间", () => {
  assert.ok(uRAfterReply, "前面的测试跑过");
  assert.equal(uRAfterReply.lastInboundText, "你好，你们是做什么的？");
  assert.ok(uRAfterReply.lastInboundAt > T, "最近回复时间更新成读到新消息的时间");
});
test("再看一次没有新消息的会话：不改最近回复时间、不推迟已经排好的回复、不多算「今天回复你的人」", async () => {
  const yesterday = (() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime() - 36e5;
  })();
  const due = Date.now() + 5 * 36e5;
  await seed({
    userId: "uY",
    nickname: "小Y",
    positionId: W,
    status: "chatting",
    greetedAt: T,
    chatUrl: `https://www.xiaohongshu.com/chat?openUid=uY`,
    needsCheck: true,
    lastInboundAt: yesterday,
    lastInboundText: "昨天的消息",
    replyDueAt: due,
    aiRounds: 0
  });
  await db.add("messages", { userId: "uY", direction: "out", text: "hi", at: T, by: "ai", sendState: "sent", kind: "greet" });
  await db.add("messages", { userId: "uY", direction: "in", text: "昨天的消息", at: yesterday, remoteId: "uY.2", by: "unknown", sendState: "received" });
  sim.chats.uY = [{ remoteId: "uY.1", direction: "out", text: "hi" }, { remoteId: "uY.2", direction: "in", text: "昨天的消息" }];
  const repliedBefore = (await send({ type: "status" })).counters.replied;
  await send({ type: "saveSettings", settings: { ...RUN_SETTINGS, workHours: { start: "00:00", end: "00:00", browseOutside: true }, replyDelay: { min: 600, max: 600 } } });
  await send({ type: "start" });
  try {
    await waitFor(async () => (await getC("uY")).candidate.lastCheckAt > 0, 3e4, "打开小Y 的私信看一次");
  } finally {
    await send({ type: "stop" });
  }
  const r = await getC("uY");
  assert.equal(r.messages.filter((m) => m.direction === "in").length, 1, "没有新消息");
  assert.equal(r.candidate.status, "chatting");
  assert.equal(r.candidate.lastInboundText, "昨天的消息");
  assert.equal(r.candidate.lastInboundAt, yesterday, "最近回复时间不变");
  assert.equal(r.candidate.replyDueAt, due, "排好的回复不往后推");
  assert.equal((await send({ type: "status" })).counters.replied, repliedBefore, "昨天回复的人不算进今天");
});
test("打招呼时发现会话里已经有外发消息：当作你在跟进（人工已接手），不发开场白、不发「需要人工」提醒，并且算联系过", async () => {
  await seed({ userId: "uO", nickname: "小O", positionId: W, status: "qualified", screen: { stage: "profile", fit: "yes", score: 99, persona: "设计师" } });
  sim.chats.uO = [{ remoteId: "uO.1", direction: "out", text: "你好，我是本人，之前在别处聊过" }];
  await send({ type: "saveSettings", settings: { ...RUN_SETTINGS, workHours: { start: "00:00", end: "00:00", browseOutside: true } } });
  sim.visits = [];
  const nBefore = notifications.length;
  await send({ type: "start" });
  try {
    await waitFor(async () => (await getC("uO")).candidate.status === "human_took_over", 3e4, "小O 当作你在跟进");
  } finally {
    await send({ type: "stop" });
  }
  assert.ok(!sim.visits.includes("send:uO"), "没有再发开场白");
  const r = await getC("uO");
  assert.match(r.candidate.handoffReason, /自己回复/);
  assert.ok(r.candidate.handledAt > 0);
  assert.equal(r.contacted, true, "会话里已经有外发消息，算联系过");
  assert.ok(!notifications.slice(nBefore).some((n) => /小O/.test(n.title)), "没有发「需要人工」提醒");
  assert.ok(!(await send({ type: "listCandidates", waiting: true })).items.some((x) => x.userId === "uO"), "不在等你处理里");
  const s = await send({ type: "setCandidateStatus", userId: "uO", status: "qualified" });
  assert.match(s.error || "", /已经给这个人发过消息/, "不能再标为合适（不然会再写一遍开场白、再打开私信）");
});
