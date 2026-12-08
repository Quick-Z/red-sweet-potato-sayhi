import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
const realNow = Date.now;
const t0 = realNow();
Date.now = () => t0 + (realNow() - t0) * 60;
const ME = "me0000000000000000000000";
const note = (id, uid, title, nickname) => ({ noteId: id, noteToken: "nt" + id, title, type: "normal", timeText: "1天前", likes: "1", userId: uid, nickname, userToken: "ut" + uid });
const SEARCH = {
  "求职 室内设计": [
    note("n1", "uA", "求职｜三年家装设计师作品集", "小A"),
    note("n2", "uB", "急招室内设计助理！包住", "某某装饰"),
    note("n3", "uC", "室内设计师都去哪找工作", "小C"),
    note("n4", ME, "我自己的帖子", "我"),
    note("n5", "uA", "小A 的另一篇", "小A")
  ],
  "找工作 佛山": [note("n6", "uD", "佛山找设计工作", "小D")]
};
const PROFILES = {
  uA: { nickname: "小A", redId: "1", ipLocation: "广东", desc: "家装设计 3 年", fans: "100", follows: "10", interaction: "500", posted: 3, tags: [], fstatus: "none", notes: [{ id: "n1", token: "t", title: "作品集" }] },
  uC: { nickname: "小C", redId: "3", ipLocation: "北京", desc: "学生", fans: "3", follows: "1", interaction: "0", posted: 1, tags: [], fstatus: "none", notes: [] },
  uD: { nickname: "小D", redId: "4", ipLocation: "广东", desc: "", fans: "1", follows: "1", interaction: "0", posted: 1, tags: [], fstatus: "none", notes: [] },
  uN: { nickname: "小N", redId: "5", ipLocation: "广东", desc: "设计师，作品集在主页", fans: "20", follows: "2", interaction: "30", posted: 1, tags: [], fstatus: "none", notes: [{ id: "n20", token: "t", title: "我的作品集" }] }
};
const sim = { visits: [], block: null, chats: {} };
const chatKey = (url) => {
  const u = new URL(url);
  return u.searchParams.get("openUid") || "";
};
let chatMsgSeq = 1;
const pushChat = (uid, direction, text) => {
  (sim.chats[uid] = sim.chats[uid] || []).push({ remoteId: `${uid}.${chatMsgSeq++}`, direction, text });
};
function fakeExec(tab, name, args) {
  const url = new URL(tab.url);
  switch (name) {
    case "pageProbe":
      return { url: tab.url, hasState: true, loggedIn: true, me: { userId: ME, nickname: "测试账号" } };
    case "pageDetectBlock":
      return sim.block && sim.block.match.test(tab.url) ? sim.block.result : null;
    case "pageSearchState": {
      const kw = url.searchParams.get("keyword");
      return SEARCH[kw] ? { ready: true, keyword: kw, count: SEARCH[kw].length, sortedNewest: false } : { notReady: true };
    }
    case "pageSearchSortNewest":
      return { ok: true };
    case "pageSearchScroll":
      return { count: 5, loaded: 0 };
    case "pageReadSearchNotes":
      return SEARCH[url.searchParams.get("keyword")];
    case "pageReadNote": {
      const id = args[0];
      sim.visits.push("note:" + id);
      if (id === "n3") return { ok: false, gone: true, reason: "当前笔记暂时无法浏览" };
      return { ok: true, note: { noteId: id, title: "t", desc: "正文：三年经验，会 CAD", tags: ["室内设计"], time: 1, ipLocation: "广东" } };
    }
    case "pageReadProfile": {
      const uid = args[0];
      sim.visits.push("profile:" + uid);
      return PROFILES[uid] ? { ok: true, profile: PROFILES[uid] } : { ok: false, gone: true, reason: "用户不存在" };
    }
    case "pageReadChatList": {
      const items = Object.entries(sim.chats).map(([uid, msgs]) => ({
        userId: uid,
        kind: "c2c",
        name: PROFILES[uid] && PROFILES[uid].nickname || uid,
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
      const uid = chatKey(tab.url) || args[0];
      const text = args[0];
      sim.visits.push("send:" + uid);
      pushChat(uid, "out", text);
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
const feishu = { rows: new Map(), messages: [], nextId: 1 };
const ai = { calls: [] };
const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  if (u.host === "ai.test") {
    const body = JSON.parse(init.body);
    const prompt = body.messages.map((m) => m.content).join("\n");
    let out;
    if (/生成 3/.test(prompt) && /关键词/.test(prompt)) {
      ai.calls.push("plan");
      out = { keywords: ["设计师 作品集", "设计师 日常"] };
    } else if (/第一条私信/.test(prompt)) {
      ai.calls.push("opener");
      out = { message: "你好" };
    } else if (/替用户回复/.test(prompt)) {
      ai.calls.push("reply");
      out = { message: "在的，你说", intent: "undecided", handoff: false, summary: "对方回复了", nextStep: "" };
    } else if (/挑出值得/.test(prompt)) {
      ai.calls.push("prescreen");
      const lines = prompt.split("\n").filter((l) => /^\d+\. 标题/.test(l));
      out = { items: lines.map((l, i) => ({ i, keep: /急招/.test(l) ? "no" : "maybe", reason: /急招/.test(l) ? "招聘帖" : "" })) };
    } else {
      const nick = (prompt.match(/昵称：(.*)/) || [])[1];
      ai.calls.push("screen:" + nick);
      out = nick === "小A" || nick === "小N" ? { fit: "yes", score: 85, reasons: ["三年家装经验"], risks: [], persona: "三年家装设计师" } : { fit: "no", score: 20, reasons: ["还是学生"], risks: [], persona: "学生" };
    }
    return json({ choices: [{ message: { content: JSON.stringify(out) } }] });
  }
  if (u.host === "open.feishu.cn") {
    const path = u.pathname.replace("/open-apis", "");
    const body = init.body ? JSON.parse(init.body) : null;
    if (path.endsWith("/tenant_access_token/internal")) return json({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (path.endsWith("/fields")) {
      const { FIELD_DEFS } = await import("../extension/lib/feishu.js");
      return json({ code: 0, data: { items: FIELD_DEFS.map((d, i) => ({ field_id: "f" + i, field_name: d.name })), has_more: false } });
    }
    if (path.endsWith("/records/batch_create")) {
      const records = body.records.map((r) => {
        const id = "rec" + feishu.nextId++;
        feishu.rows.set(id, r.fields);
        return { record_id: id, fields: r.fields };
      });
      return json({ code: 0, data: { records } });
    }
    if (path.endsWith("/records/batch_update")) {
      for (const r of body.records) feishu.rows.set(r.record_id, { ...feishu.rows.get(r.record_id), ...r.fields });
      return json({ code: 0, data: { records: body.records } });
    }
    if (path === "/im/v1/messages") {
      feishu.messages.push(JSON.parse(body.content));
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
const downloads = { items: new Map(), files: new Map(), nextId: 1 };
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
    update: async () => ({})
  },
  scripting: {
    executeScript: async ({ target, func, args }) => [{ result: fakeExec(tabs.get(target.tabId), func.name, args || []) }]
  },
  runtime: {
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
    notifications.push(o.title);
  }, onClicked: { addListener() {
  } } },
  downloads: {
    download: async ({ url, filename, conflictAction }) => {
      assert.equal(conflictAction, "overwrite");
      const id = downloads.nextId++;
      const item = { id, filename: "/Users/test/Downloads/" + filename, state: "complete", exists: true };
      downloads.items.set(id, item);
      downloads.files.set(item.filename, Buffer.from(url.slice(url.indexOf("base64,") + 7), "base64").toString("utf8"));
      return id;
    },
    search: async (q) => [...downloads.items.values()].filter((d) => (q.id == null || d.id === q.id) && (q.filename == null || d.filename === q.filename)),
    erase: async ({ id }) => {
      downloads.items.delete(id);
      return [id];
    },
    removeFile: async () => {
    },
    show: () => {
    },
    setUiOptions: async ({ enabled }) => {
      downloads.ui = enabled;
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
  console.log("candidates", JSON.stringify(items.map((c) => [c.userId, c.status, !!c.sourceNote, !!c.profile])));
  console.log("log", JSON.stringify(log.items.slice(0, 8).map((a) => [a.type, a.result, a.detail])));
  throw new Error("等待超时：" + what);
}
const SETTINGS = {
  mode: "screen_only",
  like: { enabled: false },
  comment: { enabled: false },
  positions: [{ id: "p1", name: "家居设计师", city: "佛山", jd: "做全屋定制设计", must: "有家装设计经验", keywords: ["求职 室内设计", "找工作 佛山"], enabled: true }],
  ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" } },
  feishu: { appId: "a", appSecret: "s", baseUrl: "https://x.feishu.cn/base/APP?table=tblT", notifyType: "chat_id", notifyId: "oc_x" },
  workHours: { start: "00:00", end: "00:00", browseOutside: true },
  limits: { profilePerDay: 3 },
  search: { minPool: 5 }
};
await import("../extension/background.js");
test("设置不完整时开始会暂停并说明原因", async () => {
  await send({ type: "saveSettings", settings: { positions: [] } });
  await send({ type: "start" });
  await waitFor(async () => (await send({ type: "status" })).runner.pauseKind === "config", 3e3, "暂停");
  const st = await send({ type: "status" });
  assert.match(st.runner.pauseReason, /需求/);
});
test("没配 AI：只搜索、收集搜索结果，不看帖子和主页；关键词到时间就搜，不等候选池", async () => {
  SEARCH["收集 关键词一"] = [note("n11", "uX", "求职：三年家具设计", "小X"), note("n12", "uY", "我的作品集", "小Y")];
  SEARCH["收集 关键词二"] = [note("n13", "uZ", "找家具设计工作", "小Z"), note("n14", "uX", "小X 的另一篇", "小X")];
  await send({ type: "saveSettings", settings: {
    positions: [{ id: "p0", name: "收集测试", keywords: ["收集 关键词一", "收集 关键词二"], enabled: true }],
    ai: { screen: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", apiKey: "" } },
    workHours: { start: "00:00", end: "00:00", browseOutside: true },
    search: { minPool: 1 }
  } });
  let st = await send({ type: "status" });
  assert.equal(st.configProblem, "", "没配 AI 也可以开始");
  assert.equal(st.aiOn, false);
  await send({ type: "start" });
  await waitFor(async () => /没配置 AI/.test((await send({ type: "status" })).runner.phaseInfo || ""), 2e4, "两个关键词都搜完");
  const { items } = await send({ type: "listCandidates" });
  assert.deepEqual(items.map((c) => c.userId).sort(), ["uX", "uY", "uZ"]);
  assert.ok(items.every((c) => c.status === "found" && c.source && c.source.noteTitle));
  assert.deepEqual(sim.visits, [], "没有打开任何帖子或主页");
  assert.deepEqual(ai.calls, [], "没有调用 AI");
  st = await send({ type: "status" });
  assert.equal(st.counters.search, 2);
  await send({ type: "stop" });
});
test("搜索 → 标题初筛 → 看帖子 → 看主页 → AI 筛选 → 写飞书", async () => {
  await send({ type: "saveSettings", settings: SETTINGS });
  await send({ type: "start" });
  await waitFor(async () => {
    const { items: items2 } = await send({ type: "listCandidates" });
    return items2.filter((c) => c.screen && c.screen.stage === "profile").length >= 2;
  }, 2e4, "两个人筛选完");
  const { items } = await send({ type: "listCandidates" });
  const by = Object.fromEntries(items.map((c) => [c.userId, c]));
  assert.equal(by[ME], void 0, "不收自己");
  assert.equal(by.uB.status, "screened_reject");
  assert.equal(by.uB.screen.stage, "title");
  assert.equal(by.uA.status, "qualified");
  assert.equal(by.uA.screen.score, 85);
  assert.equal(by.uA.sourceNote.desc, "正文：三年经验，会 CAD");
  assert.equal(by.uC.status, "screened_reject");
  assert.equal(by.uC.sourceNote.gone, true);
  assert.deepEqual(sim.visits.slice(0, 4), ["note:n1", "profile:uA", "note:n3", "profile:uC"]);
  await send({ type: "syncFeishu" });
  const rowsOf = () => [...feishu.rows.values()].filter((r) => ["uA", "uB", "uC"].includes(r.用户ID));
  assert.equal(rowsOf().length, 2, "标题初筛掉的人默认不写表格");
  assert.deepEqual(rowsOf().map((r) => r.状态).sort(), ["不合适", "合适待打招呼"]);
  assert.ok([...feishu.rows.values()].some((r) => r.用户ID === "uX" && r.状态 === "待筛选"), "只收集没筛选的人也写进表格");
  const total = feishu.rows.size;
  await send({ type: "syncFeishu" });
  assert.equal(feishu.rows.size, total);
});
test("没配飞书也能把数据保存到本地文件夹：文件名带日期（自动每天一个，手动另存带时间的），同一个文件只留一条下载记录", async () => {
  const { localFileNames } = await import("../extension/background.js");
  const at = new Date(2026, 11, 1, 15, 30, 12);
  assert.deepEqual(localFileNames("小红助手", at), { csv: "小红助手/候选人-2026-12-01.csv", json: "小红助手/候选人-完整数据-2026-12-01.json" }, "自动保存：每天一个");
  assert.deepEqual(localFileNames("小红助手", at, true), { csv: "小红助手/候选人-2026-12-01-1530.csv", json: "小红助手/候选人-完整数据-2026-12-01-1530.json" }, "手动保存：带时间");
  let r = await send({ type: "saveLocal" });
  assert.equal(r.ok, true, r.error);
  r = await send({ type: "saveLocal" });
  assert.equal(r.ok, true, r.error);
  assert.match(r.path, /\/小红助手\/候选人-\d{4}-\d{2}-\d{2}-\d{4}\.csv$/, "手动保存的文件名带日期和时间");
  const csv = downloads.files.get(r.path);
  assert.ok(csv.startsWith("\uFEFF昵称,主页链接,状态"), csv.slice(0, 30));
  assert.match(csv, /小A,https:\/\/www\.xiaohongshu\.com\/user\/profile\/uA/);
  assert.doesNotMatch(csv, /某某装饰/, "标题初筛掉的人默认不保存");
  assert.match(csv.slice(1).split("\r\n")[1], /^小A,/, "合适的排在前面");
  const json2 = JSON.parse(downloads.files.get(r.path.replace("/候选人-", "/候选人-完整数据-").replace(/\.csv$/, ".json")));
  assert.ok(json2.candidates.some((c) => c.userId === "uB"), "JSON 备份里是全部数据");
  const names = [...downloads.items.values()].map((d) => d.filename);
  assert.equal(new Set(names).size, names.length, "同一个文件只留最新一条下载记录");
  const st = await send({ type: "status" });
  assert.equal(st.local.path, r.path);
  assert.equal(downloads.ui, true, "写完要把下载提示打开");
});
test("每天看主页的上限写在代码里", async () => {
  await waitFor(async () => (await send({ type: "status" })).counters.profile >= 3, 2e4, "看到第 3 个主页");
  await waitFor(async () => (await send({ type: "status" })).runner.phase === "idle", 2e4, "停下来");
  const st = await send({ type: "status" });
  assert.equal(st.counters.profile, 3);
  assert.match(st.runner.phaseInfo, /看主页的次数已到上限/);
  assert.equal(sim.visits.filter((v) => v.startsWith("profile:")).length, 3);
});
test("一句话需求：AI 生成关键词 → 筛人 → 只发一句问候 → 收到回复后自动回复", async () => {
  SEARCH["设计师 作品集"] = [note("n20", "uN", "设计师｜我的作品集", "小N")];
  SEARCH["设计师 日常"] = [];
  sim.chats = {};
  sim.visits = [];
  await send({ type: "saveSettings", settings: {
    mode: "auto",
    positions: [{ id: "pN", prompt: "找设计师，简单打个招呼，只说你好 / hi / hello 里的一个，不要介绍工作；对方回复后自然聊两句。", keywords: [], enabled: true, target: 0 }],
    ai: { screen: { baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" } },
    workHours: { start: "00:00", end: "00:00", browseOutside: true },
    limits: { profilePerDay: 10, greetPerDay: 10 },
    search: { minPool: 1, researchHours: 12 },
    pace: { restEvery: 0, opDelayMin: 10, opDelayMax: 10 },
    replyDelay: { min: 0, max: 0 },
    maxAiRounds: 2,
    inboxCheck: { start: "00:00", end: "00:00", min: 3, max: 3 }
  } });
  await send({ type: "start" });
  await waitFor(async () => {
    const { items } = await send({ type: "listCandidates" });
    const c = items.find((x) => x.userId === "uN");
    return c && c.status === "greeted";
  }, 3e4, "给 uN 打招呼");
  assert.ok(ai.calls.includes("plan"), "先用 AI 生成搜索关键词");
  const { messages } = await send({ type: "getCandidate", userId: "uN" });
  const out = messages.filter((m) => m.direction === "out");
  assert.equal(out.length, 1, "同一个人只发一条");
  assert.match(out[0].text, /^(你好|hi|hello|嗨|您好|哈喽|hi~|hello~)$/);
  assert.equal(out[0].sendState, "sent");
  const greeted = (await send({ type: "getCandidate", userId: "uN" })).candidate;
  assert.equal(greeted.chatUrl, "https://www.xiaohongshu.com/chat?openUid=uN", "保存私信链接");
  pushChat("uN", "in", "你好，找我什么事？");
  store.runner = { ...store.runner, lastInboxAt: 0 };
  await send({ type: "start" });
  await waitFor(async () => {
    const r2 = await send({ type: "getCandidate", userId: "uN" });
    return r2.messages.filter((m) => m.direction === "out").length >= 2 && (r2.candidate.aiRounds || 0) >= 1;
  }, 3e4, "自动回复");
  const r = await send({ type: "getCandidate", userId: "uN" });
  assert.equal(r.candidate.aiRounds, 1);
  assert.equal(r.candidate.status, "chatting");
  assert.equal(r.messages.filter((m) => m.direction === "in").length, 1);
  await send({ type: "stop" });
});
test("遇到验证码立即暂停，发通知，不继续操作", async () => {
  await send({ type: "saveSettings", settings: { ...SETTINGS, limits: { profilePerDay: 10 }, positions: [{ ...SETTINGS.positions[0], keywords: ["求职 室内设计", "找工作 佛山", "设计作品集"] }] } });
  SEARCH["设计作品集"] = [note("n7", "uE", "我的设计作品集", "小E")];
  sim.block = { match: /search_result/, result: { kind: "verify", reason: "小红书弹出了验证码" } };
  const visits = sim.visits.length;
  await send({ type: "start" });
  await waitFor(async () => (await send({ type: "status" })).runner.pauseKind === "verify", 2e4, "验证码暂停");
  assert.equal(sim.visits.length, visits, "暂停后没有再打开任何页面");
  assert.ok(notifications.some((t) => /暂停/.test(t)));
  await waitFor(() => feishu.messages.length > 0, 3e3, "飞书通知");
  assert.match(JSON.stringify(feishu.messages.at(-1)), /验证/);
  await send({ type: "stop" });
});
