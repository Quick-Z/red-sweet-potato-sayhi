import { db } from "./lib/db.js";
import {
  pageProbe,
  pageDetectBlock,
  pageSearchState,
  pageSearchSortNewest,
  pageSearchScroll,
  pageReadSearchNotes,
  pageReadProfile,
  pageReadNote,
  pageLikeNote,
  pageReadNoteComments,
  pagePostComment,
  pageReadNotices,
  pageOpenNoticeTab,
  pageReadChatList,
  pageReadChat,
  pageSendChat
} from "./lib/page.js";
import { sleep, randInt, today, clip, DEFAULT_SETTINGS, normalizeSettings, novicePreset, aiReady, aiUsable, feishuReady, configProblem } from "./lib/util.js";
import { candidatesCSV, textDataUrl } from "./lib/export.js";
import {
  inWorkHours,
  quotaLeft,
  checkOutbound,
  canSendOpener,
  COMMITTED_SEND_STATES,
  needsLike,
  likeTarget,
  likePick,
  LIKE_FAIL_STOP,
  commentPick,
  replyOptions,
  COMMENT_FAIL_STOP,
  COMMENT_GAP_MIN,
  COMMENT_LOOK_TIMES,
  COMMENT_REPLIES,
  commentSent,
  dmGate,
  warmDue,
  newInteractions,
  interactionCount,
  contactTokens,
  NOTICE_EVERY_MIN,
  NOTICE_TRACK_DAYS,
  nextWorkStart,
  canManualSend,
  likeResponses
} from "./lib/rules.js";
import { chatJSON, AiError } from "./lib/llm.js";
import {
  prescreenMessages,
  normalizePrescreen,
  screenMessages,
  normalizeScreen,
  planMessages,
  normalizePlan,
  openerMessages,
  normalizeOpener,
  replyMessages,
  normalizeReply,
  commentMessages,
  normalizeComment,
  warmMessages,
  normalizeWarm,
  draftMessages,
  normalizeDraft
} from "./lib/prompts.js";
import { createFeishu, candidateFields, card, profileUrl, noteUrl, FeishuError } from "./lib/feishu.js";
import { STATUS_TEXT, PAUSE_TITLE } from "./lib/status.js";
import { CLEAN_ITEMS, CLEAN_KEYS, cleanCandidates, chatted } from "./lib/clean.js";
const LONG_WAIT_MS = 90 * 1e3;
const PAGE_TIMEOUT_MS = 3e4;
const IDLE_RECHECK_MS = 10 * 60 * 1e3;
const LOG_KEEP = 5e3;
const WORKER_CHAT_URL = "https://www.xiaohongshu.com/chat";
const DEFAULT_RUNNER = {
  running: false,
  paused: false,
  pauseKind: null,
  pauseReason: "",
  phase: "idle",
  phaseInfo: "",
  nextAt: 0,
  nextPageAt: 0,
  nextPagePhase: "wait",
  sinceRest: 0,
  errStreak: 0,
  aiErrStreak: 0,
  workerTabId: null,
  workerWindowId: null,
  workerMode: null,
  me: null,
  lastInboxAt: 0,
  commentNextAt: 0,
  lastNoticeAt: 0,
  lastLikesNoticeAt: 0,
  lastMentionsNoticeAt: 0,
  lastPageAt: 0,
  nextManualAt: 0
};
const BLOCK_KINDS = ["login", "verify", "limit"];
const manualBlocked = (r) => r.paused && BLOCK_KINDS.includes(r.pauseKind) ? r.pauseReason || PAUSE_TITLE[r.pauseKind] || "小红书要求处理" : "";
const manualKey = (t) => t.kind === "chat" || t.kind === "send" ? `${t.kind}:${t.userId}` : t.kind === "notice" ? `notice:${t.module}` : t.kind;
async function getManual() {
  const { manual } = await chrome.storage.local.get("manual");
  return { queue: Array.isArray(manual && manual.queue) ? manual.queue : [], running: manual && manual.running || "" };
}
let manualLock = Promise.resolve();
function changeManual(fn) {
  const p = manualLock.then(async () => {
    const cur = await getManual();
    const next = fn(cur) || cur;
    await chrome.storage.local.set({ manual: next });
    return next;
  });
  manualLock = p.catch(() => {
  });
  return p;
}
async function queueManual(task) {
  const t = { ...task, key: manualKey(task), at: Date.now() };
  await changeManual((m) => ({ ...m, queue: [...m.queue.filter((x) => x.key !== t.key), t] }));
  pump();
}
const removeManual = (key) => changeManual((m) => ({ ...m, queue: m.queue.filter((x) => x.key !== key) }));
const setManualRunning = (key) => changeManual((m) => ({ ...m, running: key }));
const MANUAL_ORDER = (t) => t.kind === "send" ? 0 : t.kind === "chat" && t.purpose === "draft" ? 1 : t.kind === "inbox" ? 2 : t.kind === "chat" ? 3 : 4;
async function cancelManual(reason) {
  const { queue } = await getManual();
  if (!queue.length) return;
  await changeManual((m) => ({ ...m, queue: [] }));
  for (const t of queue) {
    if (t.kind !== "send" && !(t.kind === "chat" && t.purpose === "draft")) continue;
    await db.update("candidates", t.userId, (c) => {
      if (!c || !c.draft) return c || null;
      if (c.draft.state === "sending") return { ...c, draft: { ...c.draft, state: "send_failed", error: `没有发：${reason}` } };
      if (c.draft.state === "syncing") return { ...c, draft: { ...c.draft, state: "failed", error: `没能同步他的会话：${reason}` } };
      return c;
    }).catch(() => {
    });
  }
}
let manualOnlyGen = 0;
async function stillOn(gen) {
  if (gen !== loopGen) return false;
  const r = await getRunner();
  if (isActive(r)) return true;
  return manualOnlyGen === gen && !manualBlocked(r);
}
async function getRunner() {
  const { runner } = await chrome.storage.local.get("runner");
  return { ...DEFAULT_RUNNER, ...runner || {} };
}
async function setRunner(patch) {
  const next = { ...await getRunner(), ...patch };
  await chrome.storage.local.set({ runner: next });
  scheduleBadge();
  return next;
}
async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  if (!settings) return normalizeSettings(novicePreset(DEFAULT_SETTINGS));
  return normalizeSettings({ ...DEFAULT_SETTINGS, ...settings });
}
const isActive = (r) => r.running && !r.paused;
async function getCounters(day = today()) {
  return await db.get("counters", day) || { day };
}
async function bump(kind, n = 1) {
  const day = today();
  await db.update("counters", day, (c) => {
    const x = c || { day };
    x[kind] = (x[kind] || 0) + n;
    return x;
  });
}
let logCount = 0;
async function log(type, target, result, detail = "") {
  await db.add("actions", { at: Date.now(), type, target: clip(target, 80), result, detail: clip(detail, 500), effectState: "none" }).catch(() => {
  });
  if (++logCount % 200 === 0) db.trim("actions", LOG_KEEP).catch(() => {
  });
}
async function getPosState(id) {
  return await db.get("positions", id) || { id, kw: {}, examples: {}, plan: null, recentOpeners: [] };
}
async function updatePosState(id, fn) {
  return db.update("positions", id, (cur) => fn(cur || { id, kw: {}, examples: {}, plan: null, recentOpeners: [] }));
}
const HANDS_OFF = ["human_took_over", "do_not_contact"];
const HUMAN_OWNED = ["status", "handledAt", "handoffReason", "replyDueAt", "needsCheck", "manualStatus", "greetRetryAt"];
function changedByHuman(fresh, snap) {
  if (!fresh) return "候选人已经不在了";
  if (fresh.status === "do_not_contact") return "已经设为不再联系";
  if (fresh.status === "human_took_over" || (fresh.handledAt || 0) !== (snap.handledAt || 0)) return "已经由人工接手";
  if (fresh.status !== snap.status) return `状态已经变成「${STATUS_TEXT[fresh.status] || fresh.status}」`;
  return "";
}
async function patchCandidate(userId, patch, { dirty = true, guard = null } = {}) {
  if (cleaning) return null;
  return db.update("candidates", userId, (c) => {
    if (!c) return null;
    if (guard && changedByHuman(c, guard)) patch = Object.fromEntries(Object.entries(patch).filter(([k]) => !HUMAN_OWNED.includes(k)));
    if (["needsCheck", "inboxPreview", "status", "lastInboundAt"].some((k) => k in patch)) repliedCache.at = 0;
    const now = Date.now();
    const next = { ...c, ...patch, updatedAt: now };
    if (patch.status && patch.status !== c.status) next.statusAt = now;
    if (dirty) next.feishuDirty = now;
    return next;
  }).then((c) => {
    markLocalDirty();
    return c;
  });
}
async function ensureWorkerTab(url) {
  const r = await getRunner();
  let tab = r.workerTabId != null ? await chrome.tabs.get(r.workerTabId).catch(() => null) : null;
  if (tab) {
    await chrome.tabs.update(tab.id, { url });
  } else {
    if (r.workerMode !== "tab") {
      const w = await chrome.windows.create({ url, focused: false, state: "minimized" }).catch(() => null);
      const cur = w && await chrome.windows.get(w.id).catch(() => null);
      if (cur && cur.state === "minimized") {
        tab = w.tabs[0];
        await setRunner({ workerTabId: tab.id, workerWindowId: w.id, workerMode: "window" });
      } else if (w) {
        await chrome.windows.remove(w.id).catch(() => {
        });
        await log("control", "工作窗口", "fallback", "浏览器不支持最小化窗口，改用后台标签页");
      }
    }
    if (!tab) {
      const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
      tab = await chrome.tabs.create({ url, active: false, ...win ? { windowId: win.id } : {} });
      await setRunner({ workerTabId: tab.id, workerWindowId: tab.windowId, workerMode: "tab" });
    }
  }
  chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {
  });
  return tab.id;
}
async function userIsUsingWorker() {
  const r = await getRunner();
  if (r.workerTabId == null) return false;
  const t = await chrome.tabs.get(r.workerTabId).catch(() => null);
  if (!t) return false;
  const w = await chrome.windows.get(t.windowId).catch(() => null);
  if (!w || !w.focused) return false;
  return r.workerMode === "tab" ? !!t.active : true;
}
async function hideWorker() {
  const r = await getRunner();
  const t = r.workerTabId != null ? await chrome.tabs.get(r.workerTabId).catch(() => null) : null;
  if (!t) return;
  if (r.workerMode === "window") {
    await chrome.windows.update(t.windowId, { state: "minimized" }).catch(() => {
    });
    return;
  }
  if (!t.active) return;
  const others = (await chrome.tabs.query({ windowId: t.windowId })).filter((x) => x.id !== t.id);
  others.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  if (others[0]) await chrome.tabs.update(others[0].id, { active: true }).catch(() => {
  });
}
async function focusTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (tab) await chrome.windows.update(tab.windowId, { focused: true, state: "normal" }).catch(() => {
  });
}
async function exec(tabId, func, args = [], timeoutMs = 3e4) {
  let timer;
  try {
    const [res] = await Promise.race([
      chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, args }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("EXEC_TIMEOUT")), timeoutMs);
      })
    ]);
    return res ? res.result : void 0;
  } finally {
    clearTimeout(timer);
  }
}
async function openPage(url, readFn, args, gen, timeoutMs = PAGE_TIMEOUT_MS) {
  const tabId = await ensureWorkerTab(url);
  await sleep(1e3);
  const end = Date.now() + timeoutMs;
  let completeAt = 0;
  while (Date.now() < end) {
    beat();
    if (!await stillOn(gen)) return { aborted: true };
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return { closed: true };
    const cur = t.pendingUrl || t.url || "";
    if (cur && !/^https:\/\/www\.xiaohongshu\.com\//.test(cur) && !cur.startsWith("about:")) {
      return { tabId, block: { kind: "verify", reason: "小红书跳转到了别的页面：" + clip(cur, 80) } };
    }
    if (!t.pendingUrl && /^https:\/\/www\.xiaohongshu\.com\//.test(t.url || "")) {
      const block2 = await exec(tabId, pageDetectBlock, [false]).catch(() => null);
      if (block2) return { tabId, block: block2 };
      const data = await exec(tabId, readFn, args).catch(() => ({ notReady: true }));
      if (data && !data.notReady) return { tabId, data };
    }
    if (t.status === "complete") {
      completeAt = completeAt || Date.now();
      if (Date.now() - completeAt > 1e4) break;
    } else {
      completeAt = 0;
    }
    await sleep(700);
  }
  const block = await exec(tabId, pageDetectBlock, [true]).catch(() => null);
  return { tabId, block, timeout: true };
}
async function rememberMe(tabId) {
  const r = await getRunner();
  if (r.me) return r.me;
  const p = await exec(tabId, pageProbe).catch(() => null);
  if (p && p.me) await setRunner({ me: p.me });
  return p && p.me;
}
async function pauseFor(kind, reason, tabId = null) {
  await setRunner({ paused: true, pauseKind: kind, pauseReason: reason, phase: "idle", phaseInfo: "", nextAt: 0 });
  await log("pause", PAUSE_TITLE[kind] || kind, kind, reason);
  const blocked = ["login", "verify", "limit"].includes(kind);
  if (blocked) await cancelManual(reason);
  notify(
    `pause-${kind}`,
    `小红助手已暂停：${PAUSE_TITLE[kind] || ""}`,
    blocked ? `${reason}。请打开插件的小红书窗口处理（点这条通知），处理好后在插件里点「我处理好了，继续」。` : reason
  );
  if (blocked || kind === "error" || kind === "ai") {
    const what = blocked ? "需要有人在运行插件的电脑上打开小红书窗口处理（验证码、重新登录等）。处理好后，在插件弹窗里点「我处理好了，继续」。插件不会自动破解验证码。" : kind === "ai" ? "处理好后，在插件弹窗里点「继续」。" : "请在插件控制台的「运行记录」里查看详情。";
    notifyFeishu(`⚠ 小红助手已暂停：${PAUSE_TITLE[kind] || kind}`, `**原因**：${mdSafe(reason)}

${what}`).catch(() => {
    });
  }
  if (tabId != null) chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {
  });
}
const mdSafe = (t) => String(t ?? "").replace(/[<>\[\]()*_~`#|\\]/g, (ch) => ({ "<": "＜", ">": "＞", "[": "［", "]": "］", "(": "（", ")": "）" })[ch] || " ");
function notify(id, title, message) {
  chrome.notifications.create(`${id}-${Date.now()}`, {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title,
    message: String(message).slice(0, 300),
    priority: 2
  }).catch(() => {
  });
}
async function notifyFeishu(title, markdown, buttons = [], template = "red") {
  const settings = await getSettings();
  const f = settings.feishu;
  if (!f.appId || !f.appSecret || !f.notifyId) return { skipped: true };
  const fs = createFeishu(f);
  const btns = [...buttons, f.baseUrl ? { text: "打开飞书表格", url: f.baseUrl } : null];
  try {
    await fs.sendMessage(f.notifyType, f.notifyId, "interactive", card(title, markdown, btns, template));
  } catch (e) {
    const why = String(e && e.message || e);
    await log("feishu", title, "notify_fail", why);
    await setSyncState({ lastNotifyError: why, lastNotifyErrorAt: Date.now() });
    throw e;
  }
  await setSyncState({ lastNotifyError: "", lastNotifyAt: Date.now() });
  return { ok: true };
}
async function waitDelay(ms, phase, phaseInfo = "", interruptible = true) {
  const gen = loopGen;
  const until = Date.now() + ms;
  await setRunner({ nextAt: until, phase, phaseInfo });
  while (Date.now() < until) {
    beat();
    if (!await stillOn(gen)) return false;
    if (interruptible && (await getManual()).queue.length && !manualBlocked(await getRunner())) break;
    await sleep(Math.min(1e3, until - Date.now()));
  }
  await setRunner({ nextAt: 0 });
  return true;
}
let pumping = false;
let loopGen = 0;
let cleaning = false;
let lastBeat = 0;
const STALL_MS = 5 * 60 * 1e3;
const beat = () => {
  lastBeat = Date.now();
};
async function pump(force = false) {
  if (cleaning) return;
  if (pumping && !force && Date.now() - lastBeat < STALL_MS) return;
  if (pumping) console.warn("[小红助手] 重启主循环：" + (force ? "用户操作" : "超过 5 分钟没有响应"));
  const gen = ++loopGen;
  pumping = true;
  beat();
  try {
    for (; ; ) {
      if (gen !== loopGen) return;
      beat();
      const r = await getRunner();
      const active = isActive(r);
      const manual = await getManual();
      const manualReady = manual.queue.length > 0 && !manualBlocked(r);
      if (!active && !manualReady) {
        if (manualOnlyGen === gen) await setRunner({ phase: "idle", phaseInfo: "", nextAt: 0 });
        break;
      }
      manualOnlyGen = active ? 0 : gen;
      if (manualReady) {
        if (r.nextManualAt > Date.now()) {
          if (!await waitDelay(r.nextManualAt - Date.now(), "wait", "马上开始你点的同步", false)) break;
          continue;
        }
        if (await userIsUsingWorker()) {
          if (!await waitDelay(3e4, "yield", "", false)) break;
          continue;
        }
        const settings2 = await getSettings();
        const t = [...manual.queue].sort((a, b) => MANUAL_ORDER(a) - MANUAL_ORDER(b) || a.at - b.at)[0];
        await runManual(t, settings2, gen);
        if (gen !== loopGen) return;
        await afterPageOp(settings2);
        continue;
      }
      if (r.nextAt > Date.now()) {
        if (r.nextAt - Date.now() > LONG_WAIT_MS) break;
        if (!await waitDelay(r.nextAt - Date.now(), r.phase, r.phaseInfo)) break;
        continue;
      }
      const settings = await getSettings();
      const problem = configProblem(settings);
      if (problem) {
        await pauseFor("config", problem);
        break;
      }
      const task = await pickTask(settings);
      if (task.idle) {
        await setRunner({ phase: "idle", phaseInfo: task.idle, nextAt: await idleWakeAt(settings) });
        saveLocal().catch(() => {
        });
        break;
      }
      if (task.pageOp) {
        if (r.nextPageAt > Date.now()) {
          await setRunner({ nextAt: r.nextPageAt, phase: r.nextPagePhase || "wait", phaseInfo: "" });
          continue;
        }
        if (await userIsUsingWorker()) {
          await setRunner({ nextAt: Date.now() + 3e4, phase: "yield", phaseInfo: "" });
          continue;
        }
      }
      await runTask(task, settings, gen);
      if (gen !== loopGen) return;
      if (task.pageOp) await afterPageOp(settings);
    }
  } catch (e) {
    if (gen === loopGen) {
      console.error("[小红助手] 主循环异常", e);
      await pauseFor("error", "内部错误：" + (e && e.message ? e.message : e));
    }
  } finally {
    if (gen === loopGen) {
      pumping = false;
      scheduleBadge();
    }
  }
}
async function afterPageOp(settings) {
  const p = settings.pace;
  const r2 = await getRunner();
  const sinceRest = r2.sinceRest + 1;
  const rest = p.restEvery > 0 && sinceRest >= p.restEvery;
  const now = Date.now();
  await setRunner({
    sinceRest: rest ? 0 : sinceRest,
    nextPageAt: now + (rest ? randInt(p.restMin, p.restMax) : randInt(p.opDelayMin, p.opDelayMax)) * 1e3,
    nextPagePhase: rest ? "rest" : "wait",
    lastPageAt: now,
    nextManualAt: now + randInt(8, 15) * 1e3
  });
}
async function idleWakeAt(settings) {
  const now = Date.now();
  const r = await getRunner();
  const enabled = new Set(settings.positions.filter((p) => p.enabled).map((p) => p.id));
  const all = (await db.all("candidates")).filter((x) => enabled.has(x.positionId));
  const wh = settings.workHours;
  const inHours = inWorkHours(new Date(now), wh);
  const workAt = inHours ? now : nextWorkStart(new Date(now), wh).getTime();
  if (settings.novice.enabled && !inHours) return Math.max(now + 15e3, workAt);
  const times = [now + IDLE_RECHECK_MS];
  const add = (t) => {
    const x = Math.max(t || 0, workAt);
    if (x > now) times.push(x);
  };
  if (all.some((x) => x.greetedAt && WATCHED_STATUSES.includes(x.status))) {
    add(inboxOpen(settings) ? inboxDueAt(r, settings) : nextWorkStart(new Date(now), settings.inboxCheck).getTime());
  }
  for (const x of all) {
    if (x.status === "chatting" && x.replyDueAt) add(x.replyDueAt);
    if (x.status === "qualified" && x.greetRetryAt) add(x.greetRetryAt);
  }
  if (settings.comment.enabled) {
    if (r.commentNextAt) add(r.commentNextAt);
    if (all.some((x) => commentSent(x) && ["qualified", "maybe"].includes(x.status) && now - (x.comment.at || 0) <= NOTICE_TRACK_DAYS * 864e5)) {
      add((r.lastNoticeAt || 0) + NOTICE_EVERY_MIN * 6e4);
    }
  }
  return Math.max(Math.min(...times), now + 15e3);
}
const WATCHED_STATUSES = ["greeted", "no_reply", "chatting"];
const DRAFT_BUSY = ["syncing", "writing", "ready", "stale", "sending", "send_failed"];
const draftBusy = (c) => !!(c && c.draft && DRAFT_BUSY.includes(c.draft.state) && Date.now() - (c.draft.at || 0) < 6 * 3600 * 1e3);
function inboxWaitMs(settings, r) {
  const ic = settings.inboxCheck;
  const lo = Math.max(3, Math.min(ic.min, ic.max));
  const hi = Math.max(lo, ic.max);
  const seed = Math.abs(Math.imul((Number(r.lastInboxAt) || 1) | 0, 2654435761)) % 1e4;
  return Math.round((lo + (hi - lo) * (seed / 1e4)) * 6e4);
}
const inboxDueAt = (r, settings) => (r.lastInboxAt || 0) + inboxWaitMs(settings, r);
const inboxOpen = (settings, now = Date.now()) => inWorkHours(new Date(now), settings.inboxCheck);
const engageOn = (settings) => aiUsable(settings.ai.screen) && (settings.like.enabled || settings.comment.enabled && settings.limits.commentPerDay > 0);
const reachedText = (settings) => engageOn(settings) ? "不再打招呼；刷帖、点赞、评论照常，已经在聊的会接着回复" : "不再找新的人、不再打招呼，已经在聊的会接着回复";
async function notifyReached(list, settings) {
  for (const pos of list) {
    const ps = await getPosState(pos.id);
    if (ps.reachedNotified === pos.target) continue;
    await updatePosState(pos.id, (cur) => ({ ...cur, reachedNotified: pos.target }));
    const msg = `已经有 ${pos.target} 人以上有意向，达到目标了。插件${reachedText(settings)}。`;
    await log("control", pos.name || "需求", "reached", msg);
    notify(`reached-${pos.id}`, "🎯 小红助手：达到目标人数", msg);
    notifyFeishu("🎯 小红助手：达到目标人数", `${msg}

想继续打招呼，就在设置页把「有几个人表示有兴趣就停」调大，或者改成 0。`, [], "green").catch(() => {
    });
  }
}
function promptHash(s) {
  let h = 5381;
  const t = String(s || "");
  for (let i = 0; i < t.length; i++) h = (h << 5) + h + t.charCodeAt(i) | 0;
  return String(h);
}
function keywordsOf(pos, ps) {
  if (pos.keywords && pos.keywords.length) return pos.keywords;
  const plan = ps && ps.plan;
  if (!plan || plan.promptHash && plan.promptHash !== promptHash(pos.prompt)) return [];
  return plan.keywords || [];
}
async function pickTask(settings) {
  const c = await getCounters();
  const aiOn = aiUsable(settings.ai.screen);
  const positions = settings.positions.filter((p) => p.enabled);
  const posById = new Map(positions.map((p) => [p.id, p]));
  const profileLeft = quotaLeft("profile", c, settings);
  const noteLeft = quotaLeft("note", c, settings);
  const searchLeft = quotaLeft("search", c, settings);
  const greetLeft = quotaLeft("greet", c, settings);
  const replyLeft = quotaLeft("reply", c, settings);
  const workNow = inWorkHours(new Date(), settings.workHours);
  if (settings.novice.enabled && !workNow) {
    return { idle: `新手保护模式：只在 ${settings.workHours.start}–${settings.workHours.end} 浏览、点赞和评论，到时间再继续` };
  }
  const greetOn = settings.mode === "auto";
  const messaging = greetOn && aiOn && workNow;
  const likeOn = settings.like.enabled && aiOn && workNow && quotaLeft("like", c, settings) > 0 && (c.likeFailStreak || 0) < LIKE_FAIL_STOP;
  const commentLine = settings.comment.enabled && aiOn && settings.limits.commentPerDay > 0;
  const commentOn = settings.comment.enabled && aiOn && workNow && quotaLeft("comment", c, settings) > 0 && (c.commentLook || 0) < settings.limits.commentPerDay * COMMENT_LOOK_TIMES && (c.commentFailStreak || 0) < COMMENT_FAIL_STOP && !((await getRunner()).commentNextAt > Date.now());
  const all = await db.all("candidates");
  const byStatus = (s) => all.filter((x) => x.status === s);
  const reached = new Set();
  for (const p of positions) {
    if (p.target > 0 && byStatus("interested").filter((x) => x.positionId === p.id).length >= p.target) reached.add(p.id);
  }
  await notifyReached(positions.filter((p) => reached.has(p.id)), settings);
  const engage = engageOn(settings);
  const allIds = new Set(positions.map((p) => p.id));
  if (messaging) {
    const due = all.filter((x) => x.status === "chatting" && x.replyDueAt && x.replyDueAt <= Date.now() && posById.has(x.positionId) && !draftBusy(x)).sort((a, b) => a.replyDueAt - b.replyDueAt)[0];
    if (due && (replyLeft > 0 || (due.aiRounds || 0) >= settings.maxAiRounds)) {
      if ((due.aiRounds || 0) >= settings.maxAiRounds) {
        return { kind: "handoff", pageOp: false, pos: posById.get(due.positionId), cand: due, reason: `已经回了 ${due.aiRounds || 0} 条消息` };
      }
      return { kind: "reply", pageOp: true, pos: posById.get(due.positionId), cand: due };
    }
    const need = all.filter((x) => x.needsCheck && WATCHED_STATUSES.includes(x.status) && posById.has(x.positionId))[0];
    if (need) return { kind: "chat", pageOp: true, pos: posById.get(need.positionId), cand: need };
  }
  if (workNow) {
    const watched = all.filter((x) => x.greetedAt && WATCHED_STATUSES.includes(x.status) && posById.has(x.positionId));
    const r = await getRunner();
    if (watched.length && inboxOpen(settings) && Date.now() >= inboxDueAt(r, settings)) {
      return { kind: "inbox", pageOp: true };
    }
    const tracked = commentLine ? all.filter((x) => commentSent(x) && posById.has(x.positionId) && ["qualified", "maybe"].includes(x.status) && !(x.warm && x.warm.dm) && Date.now() - (x.comment.at || 0) <= NOTICE_TRACK_DAYS * 864e5) : [];
    if (tracked.length && Date.now() - (r.lastNoticeAt || 0) >= NOTICE_EVERY_MIN * 6e4) return { kind: "notice", pageOp: true };
  }
  if (messaging) {
    if (commentLine) {
      const w = all.find((x) => posById.has(x.positionId) && !reached.has(x.positionId) && warmDue(x));
      if (w) return { kind: "warm", pageOp: false, pos: posById.get(w.positionId), cand: w };
    }
    if (greetLeft > 0) {
      const warmOk = (x) => x.warm && x.warm.dm ? 1 : 0;
      const q = all.filter((x) => x.status === "qualified" && posById.has(x.positionId) && !reached.has(x.positionId) && !(x.greetRetryAt > Date.now()) && dmGate(x, { commentLine }) === "go").sort((a, b) => warmOk(b) - warmOk(a) || (b.screen && b.screen.score || 0) - (a.screen && a.screen.score || 0))[0];
      if (q && likeOn && needsLike(q)) {
        const target = likeTarget(q);
        return { kind: "like", pageOp: !!target, pos: posById.get(q.positionId), cand: q, target };
      }
      if (q) return { kind: "greet", pageOp: true, pos: posById.get(q.positionId), cand: q };
    }
  }
  if (commentOn) {
    const t = commentPick(all, { posIds: allIds, statuses: ["qualified"] });
    if (t) return { kind: "comment", pageOp: true, pos: posById.get(t.positionId), cand: t };
  }
  const likeIds = greetOn ? reached : allIds;
  if (likeOn && likeIds.size) {
    const q = likePick(all, { posIds: likeIds });
    if (q) {
      const target = likeTarget(q);
      return { kind: "like", pageOp: !!target, pos: posById.get(q.positionId), cand: q, target };
    }
  }
  const qualified = byStatus("qualified");
  const greetsLater = settings.mode === "auto" && aiOn;
  const engagePending = (x) => !!(settings.like.enabled && likePick([x]) || commentLine && commentPick([x]));
  const backlogOf = (p) => qualified.filter((x) => x.positionId === p.id && (reached.has(p.id) ? engagePending(x) : dmGate(x, { commentLine }) !== "no")).length;
  const backlogFull = new Set(greetsLater ? positions.filter((p) => backlogOf(p) >= settings.search.maxBacklog).map((p) => p.id) : []);
  const noFinding = new Set([...backlogFull, ...engage ? [] : reached]);
  const found = byStatus("found").filter((x) => posById.has(x.positionId) && !noFinding.has(x.positionId)).sort((a, b) => a.createdAt - b.createdAt);
  if (aiOn) {
    if (profileLeft > 0) {
      for (const pos of positions) {
        if (noFinding.has(pos.id)) continue;
        const ps = await getPosState(pos.id);
        const url = pos.examples.find((u) => !ps.examples[exampleKey(u)]);
        if (url) return { kind: "example", pageOp: true, pos, url };
      }
    }
    const needPrescreen = (x) => settings.search.prescreen && !x.prescreen && !x.sourceNote && !x.profile;
    const pre = found.find(needPrescreen);
    if (pre) {
      const kw = pre.source && pre.source.keyword;
      const batch = found.filter((x) => needPrescreen(x) && x.positionId === pre.positionId && (x.source && x.source.keyword) === kw).slice(0, 30);
      return { kind: "prescreen", pageOp: false, pos: posById.get(pre.positionId), cands: batch };
    }
    const toScreen = found.find((x) => x.profile);
    if (toScreen) return { kind: "screen", pageOp: false, pos: posById.get(toScreen.positionId), cand: toScreen };
    for (const cand of found) {
      const needNote = settings.search.readSourceNote && cand.source && cand.source.noteId && !cand.sourceNote;
      if (needNote && noteLeft > 0) return { kind: "note", pageOp: true, pos: posById.get(cand.positionId), cand };
      if (profileLeft > 0) return { kind: "profile", pageOp: true, pos: posById.get(cand.positionId), cand };
      break;
    }
  }
  if (searchLeft > 0 && (!aiOn || profileLeft > 0)) {
    const due = Date.now() - settings.search.researchHours * 3600 * 1e3;
    for (const pos of positions) {
      if (noFinding.has(pos.id)) continue;
      if (aiOn && found.filter((x) => x.positionId === pos.id).length >= settings.search.minPool) continue;
      const ps = await getPosState(pos.id);
      const kws = keywordsOf(pos, ps);
      if (!kws.length && aiOn) return { kind: "plan", pageOp: false, pos };
      const kw = kws.filter((k) => !(ps.kw[k] > due)).sort((a, b) => (ps.kw[a] || 0) - (ps.kw[b] || 0))[0];
      if (kw) return { kind: "search", pageOp: true, pos, keyword: kw };
    }
  }
  if (commentOn) {
    const t = commentPick(all, { posIds: allIds });
    if (t) return { kind: "comment", pageOp: true, pos: posById.get(t.positionId), cand: t };
  }
  if (messaging && replyLeft <= 0 && all.some((x) => x.status === "chatting" && x.replyDueAt && x.replyDueAt <= Date.now() && posById.has(x.positionId))) {
    return { idle: `今天给联系人的私信已经发了 ${c.reply || 0} 条，到了上限（${settings.limits.replyPerDay}），有人回复也等明天再回` };
  }
  if (!aiOn) {
    if (searchLeft <= 0) return { idle: `没配置 AI，只搜索收集。今天搜索次数已到上限（${settings.limits.searchPerDay}），明天自动继续` };
    return { idle: `没配置 AI，只搜索收集。关键词都在 ${settings.search.researchHours} 小时内搜过了，到时间再搜` };
  }
  if (positions.length && positions.every((p) => reached.has(p.id))) {
    const n = byStatus("interested").filter((x) => posById.has(x.positionId)).length;
    if (!engage) return { idle: `已经有 ${n} 人有意向，达到目标了，现在只回复已经在聊的人` };
    let why = "暂时没有要做的";
    if (!workNow) why = `现在是下班时间，${settings.workHours.start} 以后继续`;
    else if (searchLeft <= 0 && profileLeft <= 0) why = "今天搜索和看主页的次数都用完了，明天继续";
    else if (searchLeft <= 0) why = `今天搜索次数已到上限（${settings.limits.searchPerDay}），明天继续`;
    else if (profileLeft <= 0) why = `今天看主页的次数已到上限（${settings.limits.profilePerDay}），明天继续`;
    else if (positions.every((p) => backlogFull.has(p.id))) why = `还有 ${settings.search.maxBacklog} 个人等着点赞评论，先处理完再找新的`;
    else why = `关键词都在 ${settings.search.researchHours} 小时内搜过了，到时间再搜`;
    return { idle: `已经有 ${n} 人有意向，达到目标了：不再打招呼，刷帖、点赞、评论照常。${why}` };
  }
  if (greetsLater && !messaging && (qualified.some((x) => posById.has(x.positionId) && !reached.has(x.positionId)) || all.some((x) => x.status === "chatting" && x.replyDueAt && posById.has(x.positionId)))) {
    return { idle: `现在是下班时间（${settings.workHours.start}–${settings.workHours.end} 以外），打招呼和回复等上班后自动继续` };
  }
  if (messaging && commentLine && qualified.some((x) => posById.has(x.positionId) && ["comment", "wait"].includes(dmGate(x, { commentLine })))) {
    return { idle: "合适的人先评论，等他们互动（或评论满 1 天）、AI 判断合适再私信" };
  }
  const vetoed = qualified.filter((x) => posById.has(x.positionId) && dmGate(x, { commentLine }) === "no").length;
  if (messaging && vetoed && vetoed === qualified.filter((x) => posById.has(x.positionId)).length) {
    return { idle: `合适的人里有 ${vetoed} 个，AI 看过他们的互动后决定先不私信（想私信的话，在控制台把他标为合适）` };
  }
  if (messaging && greetLeft <= 0 && qualified.length) return { idle: `今天打招呼的次数已到上限（${settings.limits.greetPerDay}），明天自动继续` };
  if (found.length && profileLeft <= 0) return { idle: `今天看主页的次数已到上限（${settings.limits.profilePerDay}），明天自动继续` };
  if (searchLeft <= 0) return { idle: `今天搜索次数已到上限（${settings.limits.searchPerDay}），明天自动继续` };
  if (profileLeft <= 0) return { idle: `今天看主页的次数已到上限（${settings.limits.profilePerDay}），明天自动继续` };
  if (positions.length && positions.every((p) => noFinding.has(p.id))) return { idle: `合适待打招呼的人已积压 ${settings.search.maxBacklog} 个，先不找新的人，打完招呼再继续` };
  if (messaging && qualified.some((x) => posById.has(x.positionId) && !reached.has(x.positionId) && x.greetRetryAt > Date.now())) return { idle: "AI 刚才没写出能用的开场白，过几分钟再试" };
  return { idle: `关键词都在 ${settings.search.researchHours} 小时内搜过了，待筛选的人也处理完了` };
}
async function runTask(task, settings, gen) {
  switch (task.kind) {
    case "search":
      return runSearch(task.pos, task.keyword, settings, gen);
    case "note":
      return runNote(task.cand, gen);
    case "profile":
      return runProfile(task.cand, gen);
    case "prescreen":
      return runPrescreen(task.pos, task.cands, settings);
    case "screen":
      return runScreen(task.pos, task.cand, settings);
    case "example":
      return runExample(task.pos, task.url, gen);
    case "plan":
      return runPlan(task.pos, settings);
    case "like":
      return runLike(task.cand, task.target, settings, gen);
    case "comment":
      return runComment(task.pos, task.cand, settings, gen);
    case "notice":
      return runNotice(settings, gen);
    case "warm":
      return runWarm(task.pos, task.cand, settings);
    case "greet":
      return runGreet(task.pos, task.cand, settings, gen);
    case "inbox":
      return runInbox(settings, gen);
    case "chat":
      return runChatCheck(task.cand, settings, gen);
    case "reply":
      return runReply(task.pos, task.cand, settings, gen);
    case "handoff":
      return runHandoff(task.cand, task.reason);
    default:
      throw new Error("未知任务 " + task.kind);
  }
}
async function pageFailed(what, tabId) {
  const r = await setRunner({ errStreak: (await getRunner()).errStreak + 1 });
  await log("page", what, "no_data");
  if (r.errStreak >= 3) {
    await pauseFor("error", `连续 ${r.errStreak} 次页面没加载出数据（最后一次：${what}），可能是网络问题或小红书限制，请看一下插件的小红书窗口`, tabId);
  }
}
async function handleBlock(block, tabId) {
  const kind = ["login", "verify", "limit"].includes(block.kind) ? block.kind : "verify";
  await pauseFor(kind, block.reason, tabId);
}
function searchUrl(keyword) {
  return `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(keyword)}&source=web_explore_feed`;
}
const planning = new Map();
function planKeywords(pos, settings) {
  const key = `${pos.id}|${promptHash(pos.prompt)}`;
  if (!planning.has(key)) planning.set(key, planKeywordsNow(pos, settings).finally(() => planning.delete(key)));
  return planning.get(key);
}
async function planKeywordsNow(pos, settings) {
  let kws = normalizePlan(await aiJSON(settings.ai.screen, planMessages(pos), settings));
  if (!kws.length) {
    kws = [clip(String(pos.prompt || "").replace(/[，。；、,:：\n].*$/s, "").trim(), 12)].filter((x) => x.length >= 2);
  }
  await updatePosState(pos.id, (ps) => ({ ...ps, plan: { promptHash: promptHash(pos.prompt), keywords: kws, at: Date.now() } }));
  await log("search", "生成搜索关键词", kws.length ? "ok" : "empty", kws.join(" / "));
  return kws;
}
async function runPlan(pos, settings) {
  await setRunner({ phase: "ai", phaseInfo: `想搜索关键词（${clip(pos.prompt, 20)}）`, nextAt: 0 });
  let kws = [];
  try {
    kws = await planKeywords(pos, settings);
    await setRunner({ aiErrStreak: 0 });
  } catch (e) {
    if (await aiFailed(e)) return;
    await log("ai", "生成搜索关键词", "parse_error", e.message);
  }
  if (!kws.length) await pauseFor("config", "AI 没想出搜索词。请在设置页「更多设置 → 找人方式」的「自己指定搜索词」里填几个");
}
async function keywordInfo(pos) {
  const ps = await getPosState(pos.id);
  const plan = ps.plan || null;
  const searched = Object.entries(ps.kw || {}).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, at]) => ({ keyword: k, at }));
  if (pos.keywords && pos.keywords.length) return { source: "user", keywords: pos.keywords, searched };
  if (!plan || !plan.keywords) return { source: "none", keywords: [], searched };
  const stale = !!(plan.promptHash && plan.promptHash !== promptHash(pos.prompt));
  return { source: "ai", keywords: plan.keywords, stale, at: plan.at || 0, searched };
}
async function runSearch(pos, keyword, settings, gen) {
  await bump("search");
  await setRunner({ phase: "search", phaseInfo: keyword, nextAt: 0 });
  await updatePosState(pos.id, (ps) => ({ ...ps, kw: { ...ps.kw, [keyword]: Date.now() } }));
  const res = await openPage(searchUrl(keyword), pageSearchState, [keyword], gen);
  if (res.aborted || res.closed) return;
  if (res.block) return handleBlock(res.block, res.tabId);
  if (!res.data) {
    await log("search", keyword, "empty", "搜索结果没加载出来，或者没有结果");
    return pageFailed(`搜索「${keyword}」`, res.tabId);
  }
  const tabId = res.tabId;
  await setRunner({ errStreak: 0 });
  const me = await rememberMe(tabId);
  if (settings.search.sortNewest && !res.data.sortedNewest) {
    const s = await exec(tabId, pageSearchSortNewest, [], 25e3).catch((e) => ({ ok: false, reason: e.message }));
    if (!s || !s.ok) await log("search", keyword, "sort_failed", s && s.reason || "");
  }
  if (settings.search.scrolls > 0) {
    await exec(tabId, pageSearchScroll, [settings.search.scrolls], 6e4).catch(() => null);
  }
  const block = await exec(tabId, pageDetectBlock, [false]).catch(() => null);
  if (block) return handleBlock(block, tabId);
  const notes = await exec(tabId, pageReadSearchNotes).catch(() => null) || [];
  const seen = new Set();
  const fresh = [];
  for (const n of notes) {
    if (!n.userId || me && n.userId === me.userId || seen.has(n.userId)) continue;
    seen.add(n.userId);
    if (await db.get("candidates", n.userId)) continue;
    fresh.push(n);
    if (fresh.length >= settings.search.maxNewPerSearch) break;
  }
  const now = Date.now();
  const willPrescreen = aiUsable(settings.ai.screen) && settings.search.prescreen;
  const toAdd = [];
  for (const n of fresh) {
    if (await db.get("candidates", n.userId)) continue;
    toAdd.push({
      ...willPrescreen ? {} : { feishuDirty: now },
      userId: n.userId,
      nickname: n.nickname,
      ...okAvatar(n.avatar) ? { avatar: okAvatar(n.avatar) } : {},
      xsecToken: n.userToken,
      positionId: pos.id,
      source: { keyword, noteId: n.noteId, noteToken: n.noteToken, noteTitle: n.title, noteType: n.type, timeText: n.timeText },
      status: "found",
      createdAt: now,
      updatedAt: now,
      statusAt: now
    });
  }
  await db.putMany("candidates", toAdd);
  if (toAdd.length) markLocalDirty();
  await bump("found", toAdd.length);
  await log("search", keyword, "ok", `${notes.length} 篇帖子，新的人 ${toAdd.length} 个`);
}
async function runPrescreen(pos, cands, settings) {
  const keyword = cands[0].source && cands[0].source.keyword || "";
  await setRunner({ phase: "ai", phaseInfo: `按标题初筛 ${cands.length} 篇帖子（「${keyword}」）`, nextAt: 0 });
  const ps = await getPosState(pos.id);
  const notes = cands.map((c) => ({ title: c.source && c.source.noteTitle || "", nickname: c.nickname }));
  let verdicts;
  try {
    verdicts = normalizePrescreen(await aiJSON(settings.ai.screen, prescreenMessages(pos, keyword, notes, Object.values(ps.examples)), settings), cands.length);
    await setRunner({ aiErrStreak: 0 });
  } catch (e) {
    if (await aiFailed(e)) return;
    await log("ai", `标题初筛「${keyword}」`, "parse_error", e.message);
    verdicts = cands.map(() => ({ keep: "maybe", reason: "初筛失败" }));
  }
  const now = Date.now();
  let rejected = 0;
  for (let i = 0; i < cands.length; i++) {
    const v = verdicts[i];
    if (v.keep === "no") {
      rejected++;
      await patchCandidate(
        cands[i].userId,
        { prescreen: v, status: "screened_reject", screen: { stage: "title", fit: "no", reason: v.reason, at: now } },
        { dirty: settings.feishu.syncTitleRejects }
      );
    } else {
      await patchCandidate(cands[i].userId, { prescreen: v });
    }
  }
  await bump("titleRejected", rejected);
  await log("prescreen", `「${keyword}」${cands.length} 人`, "ok", `筛掉 ${rejected} 人，留下 ${cands.length - rejected} 人`);
  if (rejected && settings.feishu.syncTitleRejects) scheduleSync();
}
async function runNote(cand, gen) {
  await bump("note");
  await setRunner({ phase: "note", phaseInfo: `${cand.nickname}：${clip(cand.source.noteTitle, 30)}`, nextAt: 0 });
  const res = await openPage(noteUrl(cand.source.noteId, cand.source.noteToken), pageReadNote, [cand.source.noteId], gen);
  if (res.aborted || res.closed) return;
  if (res.block) return handleBlock(res.block, res.tabId);
  if (res.data && res.data.ok) {
    await setRunner({ errStreak: 0 });
    await patchCandidate(cand.userId, { sourceNote: res.data.note }, { dirty: false });
    return log("note", cand.nickname, "ok", clip(res.data.note.title, 60));
  }
  if (res.data && res.data.gone) {
    await setRunner({ errStreak: 0 });
    await patchCandidate(cand.userId, { sourceNote: { gone: true, reason: res.data.reason } }, { dirty: false });
    return log("note", cand.nickname, "gone", res.data.reason);
  }
  await patchCandidate(cand.userId, { sourceNote: { failed: true } }, { dirty: false });
  return pageFailed(`帖子《${clip(cand.source.noteTitle, 20)}》`, res.tabId);
}
async function readProfile(userId, xsecToken, gen) {
  const url = profileUrl({ userId, xsecToken });
  let res = await openPage(url, pageReadProfile, [userId], gen);
  if (res.data && res.data.ok && res.data.notesPending) {
    await sleep(2500);
    const again = await exec(res.tabId, pageReadProfile, [userId]).catch(() => null);
    if (again && again.ok) res = { ...res, data: again };
  }
  return res;
}
async function runProfile(cand, gen) {
  await bump("profile");
  await setRunner({ phase: "profile", phaseInfo: cand.nickname, nextAt: 0 });
  const res = await readProfile(cand.userId, cand.xsecToken, gen);
  if (res.aborted || res.closed) return;
  if (res.block) return handleBlock(res.block, res.tabId);
  if (res.data && res.data.ok) {
    await setRunner({ errStreak: 0 });
    const ava = okAvatar(res.data.profile.avatar);
    await patchCandidate(cand.userId, { profile: { ...res.data.profile, readAt: Date.now() }, nickname: res.data.profile.nickname || cand.nickname, ...ava ? { avatar: ava } : {} }, { dirty: false });
    return log("profile", cand.nickname, "ok", `${res.data.profile.ipLocation || ""} 粉丝 ${res.data.profile.fans ?? "?"} 帖子 ${res.data.profile.posted}`);
  }
  if (res.data && res.data.gone) {
    await setRunner({ errStreak: 0 });
    await patchCandidate(cand.userId, { status: "unavailable", unavailableReason: res.data.reason });
    scheduleSync();
    return log("profile", cand.nickname, "gone", res.data.reason);
  }
  return pageFailed(`${cand.nickname} 的主页`, res.tabId);
}
function exampleKey(url) {
  const m = String(url).match(/\/user\/profile\/([0-9a-f]+)/i);
  return m ? m[1] : url;
}
async function runExample(pos, url, gen) {
  await bump("profile");
  const userId = exampleKey(url);
  let token = "";
  try {
    token = new URL(url).searchParams.get("xsec_token") || "";
  } catch {
  }
  await setRunner({ phase: "profile", phaseInfo: "你给的样例主页", nextAt: 0 });
  const res = await readProfile(userId, token, gen);
  if (res.aborted || res.closed) return;
  if (res.block) return handleBlock(res.block, res.tabId);
  const p = res.data && res.data.ok ? res.data.profile : null;
  await updatePosState(pos.id, (ps) => ({
    ...ps,
    examples: {
      ...ps.examples,
      [userId]: p ? { userId, nickname: p.nickname, desc: p.desc, ipLocation: p.ipLocation, noteTitles: p.notes.map((n) => n.title).filter(Boolean), at: Date.now() } : { userId, failed: true, reason: res.data && res.data.reason || "没读到", at: Date.now() }
    }
  }));
  await log("example", url, p ? "ok" : "failed", p ? p.nickname : "");
  if (!p && !(res.data && res.data.gone)) return pageFailed("样例主页", res.tabId);
  await setRunner({ errStreak: 0 });
}
function aiJSON(cfg, messages, settings) {
  return chatJSON(cfg, messages, {
    timeoutMs: settings.ai.timeoutSec * 1e3,
    thinking: !!settings.ai.thinking,
    keepAlive: () => {
      beat();
      chrome.runtime.getPlatformInfo().catch(() => {
      });
    }
  });
}
const AI_STOP = {
  auth: (e) => `AI 密钥不对或已经失效（${e.status || "401"}），请到设置页「AI 帮手」里检查密钥`,
  balance: () => "AI 账户余额不足，请到 AI 服务商的网站充值后再点「继续」",
  notfound: () => "AI 的接口地址或模型名不对（404），请到设置页「AI 帮手」里检查",
  bad_request: () => "AI 不接受这个请求（400），可能是模型名不对，请到设置页「AI 帮手」里检查"
};
async function aiFailed(e) {
  const kind = e instanceof AiError ? e.kind : "network";
  if (kind === "config") {
    await pauseFor("config", e.message);
    return true;
  }
  if (AI_STOP[kind]) {
    await log("ai", "AI 接口", "error", e.message);
    await pauseFor("ai", AI_STOP[kind](e));
    return true;
  }
  if (kind === "parse") return false;
  const r = await setRunner({ aiErrStreak: (await getRunner()).aiErrStreak + 1 });
  await log("ai", "AI 接口", "error", e.message);
  if (r.aiErrStreak >= 3) {
    await pauseFor("error", `AI 接口连续 ${r.aiErrStreak} 次失败：${e.message}`);
    return true;
  }
  await setRunner({ nextAt: Date.now() + 6e4 * r.aiErrStreak, phase: "wait", phaseInfo: "" });
  return true;
}
async function runScreen(pos, cand, settings) {
  await setRunner({ phase: "ai", phaseInfo: cand.nickname, nextAt: 0 });
  const ps = await getPosState(pos.id);
  let out;
  try {
    out = normalizeScreen(await aiJSON(settings.ai.screen, screenMessages(pos, cand, Object.values(ps.examples)), settings));
    await setRunner({ aiErrStreak: 0 });
  } catch (e) {
    if (await aiFailed(e)) return;
    const fails = (cand.aiFails || 0) + 1;
    await log("ai", cand.nickname, "parse_error", e.message);
    if (fails < 2) return patchCandidate(cand.userId, { aiFails: fails }, { dirty: false });
    out = { fit: "maybe", score: 0, reasons: ["AI 输出无法解析，请人工判断"], risks: [], persona: "" };
  }
  const status = out.fit === "yes" && out.score >= settings.search.minScore ? "qualified" : out.fit === "no" ? "screened_reject" : "maybe";
  await patchCandidate(cand.userId, { status, screen: { stage: "profile", ...out, model: settings.ai.screen.model, at: Date.now() } });
  await bump("screened");
  if (status === "qualified") await bump("qualified");
  await log("screen", cand.nickname, status, `${out.score} 分：${out.reasons.join("；")}`);
  scheduleSync();
}
const chatUrl = (userId) => `${WORKER_CHAT_URL}?openUid=${encodeURIComponent(userId)}`;
async function backfillChatUrls() {
  const all = await db.all("candidates");
  const missing = all.filter((c) => c.greetedAt && !c.chatUrl);
  for (const c of missing) {
    await db.update("candidates", c.userId, (cur) => cur ? { ...cur, chatUrl: chatUrl(c.userId) } : null);
  }
  if (missing.length) await log("manual", "私信链接", "ok", `补齐 ${missing.length} 人`);
}
async function backfillInboxPreviews() {
  const all = await db.all("candidates");
  const todo = all.filter((c) => c.needsCheck && c.inboxPreview === void 0 && c.lastConvSig && WATCHED_STATUSES.includes(c.status));
  for (const c of todo) {
    const [summary = "", timeText = "", unread = ""] = String(c.lastConvSig).split("|");
    const preview = inboxPreview({ summary, timeText, unread }, await db.byIndex("messages", "userId", c.userId));
    await db.update("candidates", c.userId, (cur) => cur && cur.inboxPreview === void 0 ? { ...cur, inboxPreview: preview } : cur);
  }
  if (todo.length) {
    repliedCache.at = 0;
    await log("manual", "私信列表", "ok", `补齐 ${todo.length} 人的新消息预览`);
  }
}
const normText = (s) => String(s || "").replace(/\s+/g, "").trim();
const byTime = (a, b) => (a.at || 0) - (b.at || 0) || (a.id || 0) - (b.id || 0);
const okAvatar = (u) => /^https:\/\/[a-z0-9.-]+\.xhscdn\.com\//i.test(String(u || "")) ? String(u) : "";
async function rememberAvatar(c, url) {
  const a = okAvatar(url);
  if (a && c && c.avatar !== a) await db.update("candidates", c.userId, (cur) => cur ? { ...cur, avatar: a } : null);
}
const stripEmoji = (s) => String(s || "").replace(/\[[^\[\]\s]{1,8}R\]/g, "");
const chatCfg = (settings) => aiReady(settings.ai.chat) ? settings.ai.chat : settings.ai.screen;
function hardBanned(settings, ...texts) {
  const out = [...(settings.bannedWords || [])];
  for (const text of texts) {
    if (!text) continue;
    out.push(...contactTokens(Array.isArray(text) ? text.join("\n") : String(text)));
  }
  return [...new Set(out.filter(Boolean))];
}
const replyDelayMs = (settings) => randInt(settings.replyDelay.min, settings.replyDelay.max) * 6e4;
async function markNeedsHuman(cand, reason, patch = {}) {
  const fresh = await db.get("candidates", cand.userId);
  const why = changedByHuman(fresh, cand);
  if (why) {
    await patchCandidate(cand.userId, patch, { guard: cand });
    return log("manual", cand.nickname, "skip", `${why}，不再转人工提醒（原因：${reason}）`);
  }
  await patchCandidate(cand.userId, {
    status: "needs_human",
    handoffReason: reason,
    needsCheck: false,
    replyDueAt: 0,
    handledAt: 0,
    ...patch
  }, { guard: cand });
  await log("manual", cand.nickname, "needs_human", reason);
  scheduleBadge();
  notify(`human-${cand.userId}-${Date.now()}`, `需要人工：${cand.nickname}`, reason);
  notifyFeishu(
    `🙋 需要人工：${cand.nickname}`,
    `**原因**：${mdSafe(reason)}

主页：https://www.xiaohongshu.com/user/profile/${encodeURIComponent(cand.userId)}`
  ).catch(() => {
  });
}
async function runHandoff(cand, reason) {
  await markNeedsHuman(cand, reason, { summary: cand.summary || "" });
}
async function syncChatMessages(cand, list) {
  const existing = await db.byIndex("messages", "userId", cand.userId);
  if (cleaning) return { all: existing, inbound: 0, human: false, lastDirection: "" };
  const seen = new Set(existing.map((m) => m.remoteId).filter(Boolean));
  const outPool = new Map();
  for (const m of existing) {
    if (m.direction !== "out") continue;
    const k = normText(m.text);
    if (!outPool.has(k)) outPool.set(k, []);
    outPool.get(k).push(m);
  }
  const used = new Set();
  const page = [];
  let inbound = 0;
  let human = false;
  let seq = Date.now();
  for (const m of list) {
    if (m.direction === "out") {
      const byRemote = m.remoteId ? existing.find((x) => x.remoteId === m.remoteId) : null;
      if (byRemote) {
        page.push({ m, row: byRemote });
        continue;
      }
      const pool = outPool.get(normText(m.text));
      const same = pool && pool.find((x) => !used.has(x.id));
      if (same) {
        used.add(same.id);
        page.push({ m, row: same });
        continue;
      }
      human = true;
      page.push({ m, row: null, add: true });
      continue;
    }
    const old = m.remoteId && seen.has(m.remoteId)
      ? existing.find((x) => x.remoteId === m.remoteId)
      : existing.find((x) => x.direction === "in" && !x.remoteId && normText(x.text) === normText(m.text));
    if (old) {
      page.push({ m, row: old });
      continue;
    }
    const record = {
      userId: cand.userId,
      direction: "in",
      text: clip(m.text, 1e3),
      at: seq++,
      remoteId: m.remoteId || "",
      by: "unknown",
      sendState: "received",
      ...m.ctype ? { ctype: m.ctype } : {},
      ...Array.isArray(m.images) && m.images.length ? { images: m.images.filter((u) => /^https:\/\//.test(u)).slice(0, 4) } : {}
    };
    const id = await db.add("messages", record);
    inbound++;
    page.push({ m, row: { ...record, id } });
  }
  for (let i = page.length - 1; i >= 0; i--) {
    const p = page[i];
    if (!p.add) continue;
    const next = page.slice(i + 1).map((x) => x.row).find((r) => r && r.at > 0);
    const prev = page.slice(0, i).reverse().map((x) => x.row).find((r) => r && r.at > 0);
    const m = p.m;
    const record = {
      userId: cand.userId,
      direction: "out",
      text: clip(m.text, 1e3),
      at: next ? next.at - 0.001 : prev ? prev.at + 0.001 : Date.now(),
      remoteId: m.remoteId || "",
      by: "human",
      sendState: "sent",
      kind: "manual",
      external: true,
      ...m.ctype ? { ctype: m.ctype } : {},
      ...Array.isArray(m.images) && m.images.length ? { images: m.images.filter((u) => /^https:\/\//.test(u)).slice(0, 4) } : {}
    };
    const id = await db.add("messages", record);
    p.row = { ...record, id };
    p.add = false;
  }
  const all = (await db.byIndex("messages", "userId", cand.userId)).sort(byTime);
  const lastDirection = list.length ? list[list.length - 1].direction : "";
  return { all, inbound, human, lastDirection };
}
async function manualSendCheck(cand, gen) {
  if (!await stillOn(gen)) return "插件刚停下或重新开始过";
  const fresh = await db.get("candidates", cand.userId);
  if (!fresh) return "这个人的记录不见了";
  if (fresh.status === "do_not_contact") return "他已经设为「不再联系」";
  if (await userIsUsingWorker()) return "你正在用插件的小红书标签页";
  return "";
}
async function preSendCheck(cand, settings, gen = loopGen) {
  const why = changedByHuman(await db.get("candidates", cand.userId), cand);
  if (why) return why;
  const r = await getRunner();
  if (!isActive(r)) return "插件已经暂停或停止";
  if (gen !== loopGen) return "插件刚重新开始过";
  if (!inWorkHours(new Date(), settings.workHours)) return "已经过了工作时间";
  if (await userIsUsingWorker()) return "你正在用插件的小红书标签页";
  return "";
}
async function markHumanReplied(cand) {
  const c = await patchCandidate(cand.userId, {
    status: cand.status === "interested" ? "interested" : "human_took_over",
    handledAt: Date.now(),
    handoffReason: "发现你已经自己回复了，插件不再插手",
    needsCheck: false,
    replyDueAt: 0,
    chatUrl: cand.chatUrl || chatUrl(cand.userId)
  }, { guard: cand });
  await log("manual", cand.nickname, "human_replied", "会话里有不是插件发的消息，当作你已经接手");
  scheduleBadge();
  scheduleSync(2e3);
  return c;
}
async function aiCouldNotWrite(cand, kind, e) {
  const what = kind === "greet" ? "开场白" : "回复";
  await log("ai", cand.nickname, "parse_error", `写${what}：${e && e.message || e}`);
  const fails = (cand.writeFails || 0) + 1;
  if (fails >= 2) return markNeedsHuman(cand, `AI 连续两次没写出能用的${what}，请你看一下`, { writeFails: 0, greetRetryAt: 0 });
  const later = Date.now() + 10 * 6e4;
  await patchCandidate(cand.userId, kind === "greet" ? { writeFails: fails, greetRetryAt: later } : { writeFails: fails, replyDueAt: later }, { guard: cand });
}
async function sendChatText(cand, text, kind, tabId, settings, gen) {
  const manual = kind === "manual";
  const final = checkOutbound(text, {
    kind: kind === "greet" ? "opener" : "reply",
    bannedWords: settings.bannedWords || [],
    recruitGuard: !manual && settings.guardRecruit !== false
  });
  if (!final.ok) {
    await log(manual ? "manual" : "reply", cand.nickname, "blocked", `要发的内容没过最终检查：${final.problems.join("；")}，没有发`);
    return { ok: false, skipped: `内容没过最终检查：${final.problems.join("；")}` };
  }
  const stop = manual ? await manualSendCheck(cand, gen) : await preSendCheck(cand, settings, gen);
  if (stop) return { ok: false, skipped: stop, superseded: gen !== loopGen || !isActive(await getRunner()) };
  const committed = {
    userId: cand.userId,
    direction: "out",
    text,
    at: Date.now(),
    by: manual ? "human" : "ai",
    sendState: "sending",
    kind
  };
  const id = await db.add("messages", committed);
  await bump(kind === "greet" ? "greet" : "reply");
  const r = await exec(tabId, pageSendChat, [text, cand.userId], 25e3).catch((e) => ({ ok: false, uncertain: true, reason: "页面脚本出错：" + (e && e.message || e) }));
  if (r && r.skip) {
    await db.update("messages", id, (m) => m ? { ...m, sendState: "failed", failReason: r.reason || "" } : null);
    await bump(kind === "greet" ? "greet" : "reply", -1);
    if (manual) return { ok: false, failed: true, reason: r.reason || "页面上没法发" };
    const skips = (cand.sendSkips || 0) + 1;
    if (skips >= 3) {
      await markNeedsHuman(cand, `插件连续 ${skips} 次没法在他的会话里发消息（${r.reason || "页面上没法发"}），请你看一下`, { sendSkips: 0 });
      return { ok: false, skipped: r.reason || "页面上没法发", handedOff: true };
    }
    await patchCandidate(cand.userId, { sendSkips: skips }, { guard: cand });
    return { ok: false, skipped: r.reason || "页面上没法发" };
  }
  if (cand.sendSkips) await patchCandidate(cand.userId, { sendSkips: 0 }, { guard: cand, dirty: false });
  if (r && r.ok) {
    await db.update("messages", id, (m) => m ? { ...m, sendState: "sent" } : null);
    return { ok: true, messageId: id };
  }
  const uncertain = !r || r.uncertain !== false;
  await db.update("messages", id, (m) => m ? { ...m, sendState: uncertain ? "unknown" : "failed", failReason: r && r.reason || "" } : null);
  const why = uncertain ? `发送结果不确定（${r && r.reason || "没有确认到消息"}）。按规则不会自动重发，请打开私信窗口核对后再处理。` : `发送失败：${r && r.reason || "未知原因"}。按规则不会自动重试。`;
  if (manual) {
    if (uncertain) await patchCandidate(cand.userId, { lastOutboundAt: Date.now() }, { dirty: false });
    return { ok: false, messageId: id, uncertain, failed: !uncertain, reason: why };
  }
  await markNeedsHuman(cand, why, { lastOutboundAt: uncertain ? Date.now() : cand.lastOutboundAt });
  return { ok: false, messageId: id, uncertain, reason: why };
}
async function generateOpener(pos, cand, settings) {
  const ps = await getPosState(pos.id);
  const recent = ps.recentOpeners || [];
  const banned = hardBanned(settings, pos.prompt, cand.profile && cand.profile.desc, cand.sourceNote && cand.sourceNote.desc, recent);
  let out = normalizeOpener(await aiJSON(chatCfg(settings), openerMessages(pos, cand, Object.values(ps.examples), recent, banned), settings), recent);
  let chk = checkOutbound(out.message, { kind: "opener", bannedWords: banned, recruitGuard: settings.guardRecruit !== false });
  if (!chk.ok) {
    await log("ai", cand.nickname, "opener_reject", chk.problems.join("；"));
    const messages = openerMessages(pos, cand, Object.values(ps.examples), recent, banned);
    messages.push({ role: "user", content: `上一条开场白不能发：${chk.problems.join("；")}。请重写一句符合要求的开场白，只输出 JSON。` });
    out = normalizeOpener(await aiJSON(chatCfg(settings), messages, settings), recent);
    chk = checkOutbound(out.message, { kind: "opener", bannedWords: banned, recruitGuard: settings.guardRecruit !== false });
  }
  return { text: out.message, problems: chk.problems };
}
async function setFailStreak(key, fn) {
  const day = today();
  let n = 0;
  await db.update("counters", day, (c) => {
    const x = c || { day };
    n = x[key] = fn(x[key] || 0);
    return x;
  });
  return n;
}
const setLikeFailStreak = (fn) => setFailStreak("likeFailStreak", fn);
async function runLike(cand, target, settings, gen) {
  const fresh = await db.get("candidates", cand.userId);
  const why = changedByHuman(fresh, cand);
  if (why) return log("like", cand.nickname, "skip", `${why}，不点赞`);
  if (!needsLike(fresh)) return;
  const record = (state2, extra = {}) => patchCandidate(cand.userId, {
    like: { state: state2, at: Date.now(), ...target ? { noteId: target.noteId, noteToken: target.token || "", noteTitle: target.title, from: target.from } : {}, ...extra }
  }, { guard: cand, dirty: false });
  if (!target) {
    await record("skipped", { reason: "没有能点赞的帖子" });
    return log("like", cand.nickname, "skip", "没有能点赞的帖子，直接打招呼");
  }
  await bump("like");
  const unbump = () => bump("like", -1);
  await setRunner({ phase: "like", phaseInfo: cand.nickname, nextAt: 0 });
  const res = await openPage(noteUrl(target.noteId, target.token), pageReadNote, [target.noteId], gen);
  if (res.aborted || res.closed) return unbump();
  if (res.block) {
    await unbump();
    return handleBlock(res.block, res.tabId);
  }
  if (res.data && res.data.gone) {
    await unbump();
    await setRunner({ errStreak: 0 });
    await record("gone", { reason: res.data.reason || "帖子看不到了" });
    return log("like", cand.nickname, "gone", `《${clip(target.title, 20)}》${res.data.reason || "看不到了"}，不点赞`);
  }
  if (!res.data || !res.data.ok) {
    await unbump();
    await record("failed", { reason: "帖子没加载出来" });
    return pageFailed(`点赞：帖子《${clip(target.title, 20)}》`, res.tabId);
  }
  await setRunner({ errStreak: 0 });
  const until = Date.now() + randInt(3, 8) * 1e3;
  while (Date.now() < until) {
    beat();
    if (gen !== loopGen || !isActive(await getRunner())) return unbump();
    await sleep(Math.min(500, until - Date.now()));
  }
  const stop = await preSendCheck(cand, settings, gen);
  if (stop) {
    await unbump();
    return log("like", cand.nickname, "skip", `${stop}，这次不点赞`);
  }
  const r = await exec(res.tabId, pageLikeNote, [target.noteId, cand.userId], 2e4).catch((e) => ({ ok: false, clicked: true, uncertain: true, reason: "页面脚本出错：" + (e && e.message || e) }));
  const ok = !!(r && r.ok);
  if (!r || !r.clicked) await unbump();
  const state = ok ? r.already ? "already" : "liked" : r && r.uncertain ? "unknown" : "failed";
  await record(state, ok ? {} : { reason: r && r.reason || "" });
  const title = `《${clip(target.title, 20)}》`;
  if (ok) {
    await setLikeFailStreak(() => 0);
    await log("like", cand.nickname, r.already ? "already" : "ok", r.already ? `${title}之前就赞过` : title);
  } else {
    const streak = await setLikeFailStreak((n) => n + 1);
    await log("like", cand.nickname, state === "unknown" ? "uncertain" : "failed", `${title}${r && r.reason || ""}，不会再点`);
    if (streak >= LIKE_FAIL_STOP) await log("like", "点赞", "stopped", `今天连续 ${streak} 次没点成，今天先不点赞了，打招呼照常`);
  }
  const block = r && r.block || await exec(res.tabId, pageDetectBlock, [false]).catch(() => null);
  if (block) return handleBlock(block, res.tabId);
}
async function setComment(userId, patch) {
  return db.update("candidates", userId, (c) => c ? { ...c, comment: { ...c.comment || {}, ...patch }, updatedAt: Date.now() } : null).then((c) => {
    markLocalDirty();
    return c;
  });
}
let commentingId = null;
async function runComment(pos, cand, settings, gen) {
  commentingId = cand.userId;
  try {
    return await commentOnce(pos, cand, settings, gen);
  } finally {
    commentingId = null;
  }
}
async function commentOnce(pos, cand, settings, gen) {
  const id = cand.userId;
  const fresh = await db.get("candidates", id);
  const why = changedByHuman(fresh, cand);
  if (why) return log("comment", cand.nickname, "skip", `${why}，不评论`);
  const src = cand.source;
  const claimed = await db.update("candidates", id, (c) => c && !c.comment ? { ...c, comment: { state: "looking", noteId: src.noteId, noteToken: src.noteToken || "", noteTitle: src.noteTitle || "", at: Date.now() } } : null);
  if (!claimed) return;
  const unclaim = () => db.update("candidates", id, (c) => c && c.comment && c.comment.state === "looking" ? (({ comment, ...rest }) => rest)(c) : null);
  const done = async (state2, extra = {}) => setComment(id, { state: state2, at: Date.now(), ...extra });
  await bump("commentLook");
  await setRunner({ phase: "comment", phaseInfo: cand.nickname, nextAt: 0 });
  const openedAt = Date.now();
  const res = await openPage(noteUrl(src.noteId, src.noteToken), pageReadNoteComments, [src.noteId], gen);
  if (res.aborted || res.closed) {
    await unclaim();
    return bump("commentLook", -1);
  }
  if (res.block) {
    await unclaim();
    return handleBlock(res.block, res.tabId);
  }
  if (res.data && res.data.gone) {
    await setRunner({ errStreak: 0 });
    await done("gone", { reason: res.data.reason || "帖子看不到了" });
    return log("comment", cand.nickname, "gone", `《${clip(src.noteTitle, 20)}》${res.data.reason || "看不到了"}，不评论`);
  }
  if (!res.data || !res.data.ok) {
    await done("failed", { reason: "帖子没加载出来" });
    return pageFailed(`评论：帖子《${clip(src.noteTitle, 20)}》`, res.tabId);
  }
  await setRunner({ errStreak: 0 });
  const d = res.data;
  const title = `《${clip(d.note.title || src.noteTitle, 20)}》`;
  if (d.mine) {
    await done("already", { reason: "这篇帖子下已经有这个号的评论" });
    return log("comment", cand.nickname, "already", `${title}下已经有这个号的评论，不再评`);
  }
  if (d.me && d.note.userId === d.me) {
    await done("skipped", { reason: "是自己的帖子" });
    return log("comment", cand.nickname, "skip", `${title}是自己的帖子`);
  }
  if (!d.loaded && d.note.commentCount && d.note.commentCount !== "0") {
    await done("skipped", { reason: "评论区没加载出来" });
    return log("comment", cand.nickname, "skip", `${title}评论区没加载出来，不评论`);
  }
  const all = await db.all("candidates");
  const sentTo = new Set((await db.all("messages")).filter((m) => m.direction === "out" && COMMITTED_SEND_STATES.includes(m.sendState)).map((m) => m.userId));
  const avoid = new Set(all.filter((x) => x.greetedAt || x.chatUrl || x.handledAt || x.lastOutboundAt || sentTo.has(x.userId) || HANDS_OFF.includes(x.status) || WAITING_STATUSES.includes(x.status)).map((x) => x.userId));
  const options = COMMENT_REPLIES ? replyOptions(d.comments, { me: d.me, avoid }) : [];
  const others = d.comments.flatMap((x) => [x.content, ...(x.subs || []).map((y) => y.content)]).filter(Boolean);
  const ps = await getPosState(pos.id);
  const recent = ps.recentComments || [];
  const banned = hardBanned(settings, pos.prompt, d.note.title, d.note.desc, d.note.tags, others, recent);
  await setRunner({ phase: "ai", phaseInfo: `想给 ${cand.nickname} 的帖子写什么评论`, nextAt: 0 });
  let out;
  let problems = [];
  try {
    const messages = commentMessages(pos, d.note, options, { recent, extraBanned: banned });
    out = normalizeComment(await aiJSON(chatCfg(settings), messages, settings), options.length);
    if (out.action !== "skip") {
      let chk = checkOutbound(out.text, { kind: "comment", bannedWords: banned, recent, others, recruitGuard: settings.guardRecruit !== false });
      if (!chk.ok) {
        await log("ai", cand.nickname, "comment_reject", chk.problems.join("；"));
        messages.push({ role: "user", content: `上一条评论不能发：${chk.problems.join("；")}。请重写一条符合要求的，或者 action 填 skip。只输出 JSON。` });
        out = normalizeComment(await aiJSON(chatCfg(settings), messages, settings), options.length);
        chk = out.action === "skip" ? { ok: true, problems: [] } : checkOutbound(out.text, { kind: "comment", bannedWords: banned, recent, others, recruitGuard: settings.guardRecruit !== false });
      }
      problems = chk.problems;
    }
    await setRunner({ aiErrStreak: 0 });
  } catch (e) {
    if (await aiFailed(e)) {
      await unclaim();
      return bump("commentLook", -1);
    }
    await done("skipped", { reason: "AI 没写出能用的评论" });
    return log("ai", cand.nickname, "parse_error", `写评论：${e && e.message || e}`);
  }
  if (out.action === "skip") {
    await done("skipped", { reason: out.reason });
    return log("comment", cand.nickname, "skip", `${title}AI 觉得不适合评论：${out.reason}`);
  }
  if (problems.length) {
    await done("skipped", { reason: `没过检查：${problems.join("；")}`, draft: out.text });
    return log("comment", cand.nickname, "rejected", `${title}「${clip(out.text, 30)}」没过检查：${problems.join("；")}，不发`);
  }
  const target = out.action === "reply" ? options[out.target] : null;
  const until = openedAt + randInt(20, 60) * 1e3;
  while (Date.now() < until) {
    beat();
    if (gen !== loopGen || !isActive(await getRunner())) {
      await unclaim();
      return bump("commentLook", -1);
    }
    await sleep(Math.min(1e3, until - Date.now()));
  }
  const [cur, cnt, run] = await Promise.all([getSettings(), getCounters(), getRunner()]);
  const stop = await preSendCheck(cand, cur, gen) || (!cur.comment.enabled ? "评论已经关掉" : "") || (quotaLeft("comment", cnt, cur) <= 0 ? "今天的评论额度已经用完" : "") || ((cnt.commentFailStreak || 0) >= COMMENT_FAIL_STOP ? "今天已经停评论" : "") || (run.commentNextAt > Date.now() ? "离上一条评论还不够久" : "");
  if (stop) {
    await unclaim();
    await bump("commentLook", -1);
    return log("comment", cand.nickname, "skip", `${stop}，这次不评论`);
  }
  const replyTo = target ? { commentId: target.id, userId: target.userId, nickname: target.nickname, text: clip(target.content, 60) } : null;
  await setComment(id, { state: "sending", text: out.text, kind: target ? "reply" : "note", replyTo, at: Date.now() });
  await bump("comment");
  const prevNextAt = run.commentNextAt || 0;
  const [lo, hi] = COMMENT_GAP_MIN;
  await setRunner({ phase: "comment", phaseInfo: cand.nickname, nextAt: 0, commentNextAt: Date.now() + randInt(lo, hi) * 6e4 });
  const r = await exec(res.tabId, pagePostComment, [src.noteId, out.text, target ? { id: target.id, userId: target.userId, nickname: target.nickname } : null], 4e4).catch((e) => ({ ok: false, clicked: true, uncertain: true, reason: "页面脚本出错：" + (e && e.message || e) }));
  const ok = !!(r && r.ok);
  if (!r || !r.clicked) {
    await bump("comment", -1);
    await setRunner({ commentNextAt: prevNextAt });
  }
  const state = ok ? "sent" : r && r.uncertain ? "unknown" : "failed";
  await done(state, ok ? { commentId: r.commentId || "" } : { reason: r && r.reason || "" });
  if (r && r.clicked) await updatePosState(pos.id, (p) => ({ ...p, recentComments: [...p.recentComments || [], out.text].slice(-20) }));
  const where = target ? `${title}回复 ${clip(target.nickname, 12)}` : title;
  if (ok) {
    await setFailStreak("commentFailStreak", () => 0);
    await log("comment", cand.nickname, "ok", `${where}：「${clip(out.text, 40)}」`);
  } else {
    const streak = await setFailStreak("commentFailStreak", (n) => n + 1);
    await log("comment", cand.nickname, state === "unknown" ? "uncertain" : "failed", `${where}：「${clip(out.text, 30)}」${r && r.reason || ""}，不会再评这篇`);
    if (streak >= COMMENT_FAIL_STOP) await log("comment", "评论", "stopped", "今天有评论没发成，今天先不评论了；还没评论过的合适的人等明天评论以后再看要不要私信");
  }
  const block = r && r.block || await exec(res.tabId, pageDetectBlock, [false]).catch(() => null);
  if (block) return handleBlock(block, res.tabId);
}
const NOTICE_URL = "https://www.xiaohongshu.com/notification";
const NOTICE_TABS = [["likes", "赞和收藏"], ["connections", "新增关注"]];
async function runNotice(settings, gen, { tabs = ["mentions", "likes", "connections"] } = {}) {
  await setRunner({ phase: "notice", phaseInfo: "", nextAt: 0 });
  const full = ["likes", "connections"].every((k) => tabs.includes(k));
  const res = await openPage(NOTICE_URL, pageReadNotices, ["mentions"], gen);
  if (res.aborted || res.closed) return;
  if (res.block) return handleBlock(res.block, res.tabId);
  if (!res.data || !res.data.ok) {
    if (full) await setRunner({ lastNoticeAt: Date.now() });
    return pageFailed("通知页", res.tabId);
  }
  const now = Date.now();
  await setRunner({ errStreak: 0, lastMentionsNoticeAt: now, ...full ? { lastNoticeAt: now } : {} });
  const notices = [...res.data.items];
  for (const [key, label] of NOTICE_TABS.filter(([k]) => tabs.includes(k))) {
    const o = await exec(res.tabId, pageOpenNoticeTab, [label]).catch(() => null);
    if (!o || !o.ok) {
      await log("notice", label, "failed", o && o.reason || "点不开这一栏");
      continue;
    }
    let d = null;
    const end = Date.now() + 8e3;
    while (Date.now() < end) {
      beat();
      if (!await stillOn(gen)) return;
      await sleep(700);
      d = await exec(res.tabId, pageReadNotices, [key]).catch(() => null);
      if (d && d.ok) break;
    }
    if (d && d.ok) {
      notices.push(...d.items);
      if (key === "likes") await setRunner({ lastLikesNoticeAt: Date.now() });
    } else await log("notice", label, "no_data", "这一栏没加载出来");
  }
  const block = await exec(res.tabId, pageDetectBlock, [false]).catch(() => null);
  if (block) return handleBlock(block, res.tabId);
  const got = [];
  const back = [];
  for (const c of await db.all("candidates")) {
    const fresh = commentSent(c) ? newInteractions(c, notices) : [];
    const resp = likeResponses(c, notices);
    if (!fresh.length && !resp.length) continue;
    await db.update("candidates", c.userId, (cur) => {
      if (!cur) return null;
      const next = { ...cur, updatedAt: Date.now() };
      if (fresh.length) next.interactions = [...cur.interactions || [], ...fresh.filter((x) => !(cur.interactions || []).some((y) => y.id === x.id))].slice(-30);
      if (resp.length) next.likeResponses = [...cur.likeResponses || [], ...resp.filter((x) => !(cur.likeResponses || []).some((y) => y.id === x.id))].slice(-30);
      return next;
    });
    if (fresh.length) got.push(`${c.nickname}：${fresh.map((x) => x.kind).join("、")}`);
    if (resp.length) back.push(`${c.nickname}：${resp.map((x) => x.kind).join("、")}`);
  }
  if (got.length || back.length) markLocalDirty();
  const parts = [got.length ? `留过言的人有新互动：${got.join("；")}` : "留过言的人没有新互动"];
  if (back.length) parts.push(`赞过的人有回应：${back.join("；")}`);
  await log("notice", full ? "通知页" : "通知页（你点的同步）", "ok", `${notices.length} 条通知，${parts.join("；")}`);
}
async function runWarm(pos, cand, settings) {
  await setRunner({ phase: "ai", phaseInfo: `看 ${cand.nickname} 的互动，判断要不要私信`, nextAt: 0 });
  const fresh = await db.get("candidates", cand.userId);
  if (!fresh || changedByHuman(fresh, cand) || !warmDue(fresh)) return;
  const n = interactionCount(fresh);
  let out;
  try {
    out = normalizeWarm(await aiJSON(settings.ai.screen, warmMessages(pos, fresh, fresh.comment, fresh.interactions || []), settings));
    await setRunner({ aiErrStreak: 0 });
  } catch (e) {
    if (await aiFailed(e)) return;
    await log("ai", cand.nickname, "parse_error", `判断要不要私信：${e && e.message || e}`);
    out = { dm: false, reason: "AI 的回答看不懂，先不私信" };
  }
  const patch = { warm: { dm: out.dm, reason: out.reason, at: Date.now(), n } };
  if (out.dm && fresh.status === "maybe" && !fresh.manualStatus) patch.status = "qualified";
  await patchCandidate(cand.userId, patch, { guard: cand });
  await log("warm", cand.nickname, out.dm ? "ok" : "skip", `${n ? `评论后互动 ${n} 回` : "评论满 1 天还没互动"}：${out.dm ? "可以私信" : "先不私信"}（${out.reason || "没说理由"}）`);
  if (patch.status) scheduleSync();
}
async function runGreet(pos, cand, settings, gen) {
  const msgs = await db.byIndex("messages", "userId", cand.userId);
  const can = canSendOpener(cand, msgs);
  if (!can.ok) {
    await log("greet", cand.nickname, "skip", can.why);
    if (can.why === "已经打过招呼") return patchCandidate(cand.userId, { status: "greeted", needsCheck: false, chatUrl: cand.chatUrl || chatUrl(cand.userId) }, { guard: cand });
    return markNeedsHuman(cand, can.why, { chatUrl: cand.chatUrl || chatUrl(cand.userId) });
  }
  await setRunner({ phase: "ai", phaseInfo: `给 ${cand.nickname} 写开场白`, nextAt: 0 });
  let opener;
  try {
    opener = await generateOpener(pos, cand, settings);
    await setRunner({ aiErrStreak: 0 });
  } catch (e) {
    if (await aiFailed(e)) return;
    return aiCouldNotWrite(cand, "greet", e);
  }
  if (!opener.text || opener.problems.length) {
    return markNeedsHuman(cand, `AI 写的开场白没过规则检查${opener.problems.length ? "：" + opener.problems.join("；") : ""}`);
  }
  const early = await preSendCheck(cand, settings, gen);
  if (early) return log("greet", cand.nickname, "skip", `${early}，不发开场白`);
  const res = await openPage(chatUrl(cand.userId), pageReadChat, [cand.userId], gen);
  if (res.aborted || res.closed) return;
  if (res.block) return handleBlock(res.block, res.tabId);
  if (!res.data || !res.data.ready) {
    const block = await exec(res.tabId, pageDetectBlock, [true]).catch(() => null);
    if (block) return handleBlock(block, res.tabId);
    return pageFailed(`${cand.nickname} 的私信窗口`, res.tabId);
  }
  const sync = await syncChatMessages(cand, res.data.messages);
  if (sync.human || sync.all.some((m) => m.direction === "out" && COMMITTED_SEND_STATES.includes(m.sendState))) {
    return markHumanReplied(cand);
  }
  if (sync.all.some((m) => m.direction === "in")) {
    return markNeedsHuman(cand, "打开私信时发现对方已经发过消息，不能再当开场白", { chatUrl: chatUrl(cand.userId) });
  }
  await setRunner({ phase: "greet", phaseInfo: cand.nickname, nextAt: 0 });
  const sent = await sendChatText(cand, opener.text, "greet", res.tabId, settings, gen);
  if (sent.skipped) {
    if (!sent.superseded && !sent.handedOff) await patchCandidate(cand.userId, { greetRetryAt: Date.now() + 10 * 6e4 }, { guard: cand });
    return log("greet", cand.nickname, "skip", `${sent.skipped}，这次不发开场白`);
  }
  if (!sent.ok) return;
  await patchCandidate(cand.userId, {
    status: "greeted",
    greetedAt: Date.now(),
    lastOutboundAt: Date.now(),
    opener: opener.text,
    chatUrl: chatUrl(cand.userId),
    needsCheck: false,
    replyDueAt: 0,
    aiRounds: 0,
    intent: "",
    lastInboundText: "",
    writeFails: 0,
    greetRetryAt: 0,
    promptSnap: pos.prompt
  }, { guard: cand });
  await updatePosState(pos.id, (ps) => ({ ...ps, recentOpeners: [...ps.recentOpeners || [], opener.text].slice(-20) }));
  await log("greet", cand.nickname, "ok", `「${clip(opener.text, 40)}」`);
  scheduleSync();
}
async function runInbox(settings, gen) {
  await setRunner({ phase: "inbox", phaseInfo: "看私信列表", nextAt: 0 });
  const res = await openPage(WORKER_CHAT_URL, pageReadChatList, [], gen);
  if (res.aborted || res.closed) return;
  if (res.block) return handleBlock(res.block, res.tabId);
  if (!res.data) {
    await setRunner({ lastInboxAt: Date.now() });
    return pageFailed("私信列表", res.tabId);
  }
  await setRunner({ errStreak: 0, lastInboxAt: Date.now() });
  const list = res.data.items || [];
  const map = new Map(list.map((x) => [x.userId, x]));
  const everyone = await db.all("candidates");
  for (const c of everyone) if (map.has(c.userId)) await rememberAvatar(c, map.get(c.userId).avatar);
  const watched = everyone.filter((x) => x.greetedAt && WATCHED_STATUSES.includes(x.status));
  let changed = 0;
  const fresh = [];
  for (const c of watched) {
    const it = map.get(c.userId);
    if (!it) continue;
    const sig = `${it.summary}|${it.timeText}|${it.unread}`;
    const msgs = await db.byIndex("messages", "userId", c.userId);
    const missed = c.lastConvSig === sig && !c.needsCheck && (c.readMisses || 0) < 2 && (() => {
      const pv = inboxPreview(it, msgs);
      if (pv.mine || pv.system) return false;
      const last = msgs.filter((m) => m.direction === "in" || COMMITTED_SEND_STATES.includes(m.sendState)).sort((a, b) => (a.at || 0) - (b.at || 0)).pop();
      return !(last && last.direction === "in" && previewSeen(pv.text, [last]));
    })();
    const lastRec = msgs.filter((m) => m.direction === "in" || COMMITTED_SEND_STATES.includes(m.sendState)).sort((a, b) => (a.at || 0) - (b.at || 0)).pop();
    const already = !!lastRec && lastRec.direction === "in" && !it.unread && previewSeen(it.summary, [lastRec]);
    if (already && c.lastConvSig !== sig && !c.needsCheck) {
      await patchCandidate(c.userId, { lastConvSig: sig }, { dirty: false, guard: c });
      continue;
    }
    if (!c.lastConvSig || c.lastConvSig !== sig || c.needsCheck && c.inboxPreview === void 0 || missed) {
      const preview = inboxPreview(it, msgs);
      await patchCandidate(c.userId, { needsCheck: true, lastConvSig: sig, inboxPreview: preview }, { dirty: false, guard: c });
      changed++;
      if (!preview.mine) fresh.push(`${c.nickname}：${clip(preview.text, 20)}`);
    }
  }
  repliedCache.at = 0;
  await log("inbox", "私信列表", "ok", `${list.length} 个会话，${changed} 个有变化${fresh.length ? `（新消息：${fresh.join("；")}）` : ""}`);
  if (fresh.length && settings.mode !== "auto") {
    const who = `${fresh.slice(0, 3).join("；")}${fresh.length > 3 ? ` 等 ${fresh.length} 人` : ""}`;
    notify("newmsg", "💬 有人回复了（私信关着，插件不会自动回）", who);
    notifyFeishu("💬 小红助手：有人回复了", `私信开关关着，插件不会自动回复。

${mdSafe(who)}

想自己聊，先在控制台点「我来接手」再去小红书回复。`, [], "blue").catch(() => {
    });
  }
}
const SYSTEM_SUMMARY = /已相互关注|对方关注或回复你之前|你们已成为好友|撤回了一条消息/;
function inboxPreview(item, messages = []) {
  const text = String(item.summary || "").trim();
  const t = normText(text);
  const cut = t.replace(/(…|\.\.\.)$/, "");
  const last = messages.filter((m) => m.direction === "in" || COMMITTED_SEND_STATES.includes(m.sendState)).sort((a, b) => (a.at || 0) - (b.at || 0) || (a.id || 0) - (b.id || 0)).pop();
  const lastOut = last && last.direction === "out" ? normText(last.text) : "";
  const system = SYSTEM_SUMMARY.test(text);
  const mine = system || !!t && !item.unread && !!lastOut && (lastOut === t || cut !== t && cut.length >= 10 && lastOut.startsWith(cut));
  return { text: clip(text, 200), timeText: String(item.timeText || ""), at: Date.now(), mine, ...system ? { system: true } : {} };
}
async function readChatPage(cand, gen, { soft = false } = {}) {
  const res = await openPage(chatUrl(cand.userId), pageReadChat, [cand.userId], gen);
  if (res.aborted || res.closed) return { aborted: true, why: "插件停下了" };
  if (res.block) {
    await handleBlock(res.block, res.tabId);
    return { aborted: true, why: res.block.reason || "小红书拦住了" };
  }
  if (!res.data || !res.data.ready) {
    const block = await exec(res.tabId, pageDetectBlock, [true]).catch(() => null);
    if (block) {
      await handleBlock(block, res.tabId);
      return { aborted: true, why: block.reason || "小红书拦住了" };
    }
    await pageFailed(`${cand.nickname} 的私信窗口`, res.tabId);
    return { aborted: true, why: "他的私信窗口没加载出来" };
  }
  await rememberAvatar(cand, res.data.peerAvatar);
  const before = await db.byIndex("messages", "userId", cand.userId);
  const lastInRec = before.filter((m) => m.direction === "in" && m.remoteId).sort(byTime).pop();
  const sync = await syncChatMessages(cand, res.data.messages);
  const pv = cand.inboxPreview;
  const pageIn = res.data.messages.filter((m) => m.direction === "in");
  const why = sync.human ? "" : pv && !pv.mine && !pv.system && !previewSeen(pv.text, pageIn) ? `私信列表上最新一条是「${clip(pv.text, 30)}」，打开会话没读到` : lastInRec && !res.data.messages.some((m) => m.remoteId === lastInRec.remoteId) ? `本地记下的「${clip(lastInRec.text, 20)}」这次在会话里没读到` : "";
  if (why && soft) {
    await log("chat", cand.nickname, "incomplete", why);
    return { tabId: res.tabId, sync, data: res.data, incomplete: why };
  }
  if (why) {
    const misses = (cand.readMisses || 0) + 1;
    await log("chat", cand.nickname, "incomplete", `${why}（第 ${misses} 次）`);
    if (misses >= 2) {
      await markNeedsHuman(cand, `插件打开他的会话两次都没读到完整内容（${why}；可能是图片、表情或页面没加载全），请你看一下`, { readMisses: 0, inboxPreview: null });
    } else {
      await patchCandidate(cand.userId, { readMisses: misses }, { dirty: false, guard: cand });
    }
    return { aborted: true };
  }
  await patchCandidate(cand.userId, { inboxPreview: null, readMisses: 0 }, { dirty: false });
  return { tabId: res.tabId, sync, data: res.data };
}
function previewSeen(text, msgs) {
  const t = normText(stripEmoji(text));
  const cut = t.replace(/(…|\.\.\.)$/, "");
  if (!t) return true;
  if (msgs.some((m) => {
    const x = normText(stripEmoji(m.text));
    return x === t || cut !== t && cut.length > 0 && x.startsWith(cut);
  })) return true;
  const last = msgs[msgs.length - 1];
  return /^\[[^\[\]]{1,6}\]/.test(t) && !!(last && last.ctype);
}
async function runManual(t, settings, gen) {
  await setManualRunning(t.key);
  try {
    if (t.kind === "inbox") {
      await runInbox(settings, gen);
      const changed = (await db.all("candidates")).filter((x) => x.needsCheck && WATCHED_STATUSES.includes(x.status)).slice(0, 20);
      if (changed.length) {
        await changeManual((m) => ({
          ...m,
          queue: [...m.queue, ...changed.filter((c) => !m.queue.some((x) => x.key === `chat:${c.userId}`)).map((c) => ({ kind: "chat", userId: c.userId, purpose: "sync", key: `chat:${c.userId}`, at: Date.now() }))]
        }));
      }
    } else if (t.kind === "notice") {
      await runNotice(settings, gen, { tabs: t.tabs || (t.module === "comment" ? ["mentions"] : ["likes", "connections"]) });
    } else if (t.kind === "chat") {
      const c = await db.get("candidates", t.userId);
      if (c) await runChatSync(c, settings, gen, t.purpose);
    } else if (t.kind === "send") {
      const c = await db.get("candidates", t.userId);
      if (c) await runManualSend(c, settings, gen);
    }
  } finally {
    await changeManual((m) => ({ ...m, queue: m.queue.filter((x) => x.key !== t.key), running: "" }));
  }
}
async function runChatSync(cand, settings, gen, purpose) {
  await setRunner({ phase: "chat", phaseInfo: `${cand.nickname} 的私信`, nextAt: 0 });
  const r = await readChatPage(cand, gen, { soft: true });
  if (r.aborted) {
    if (purpose === "draft") await writeDraft(cand, settings, { note: `没能打开他的会话（${r.why || "插件停下了"}），按插件里记下的聊天记录写的` });
    return;
  }
  const { sync } = r;
  const watched = WATCHED_STATUSES.includes(cand.status);
  if (sync.human && (watched || cand.status === "needs_human")) {
    await markHumanReplied(cand);
  } else if (watched && !r.incomplete) {
    await applyChatSync(cand, sync, settings);
  } else {
    const patch = { lastCheckAt: Date.now(), chatUrl: cand.chatUrl || chatUrl(cand.userId) };
    if (sync.inbound > 0) {
      const lastIn = [...sync.all].reverse().find((m) => m.direction === "in");
      Object.assign(patch, { lastInboundAt: Date.now(), lastInboundText: lastIn ? clip(lastIn.text, 300) : "" });
    }
    await patchCandidate(cand.userId, patch, { dirty: sync.inbound > 0 });
    await log("chat", cand.nickname, r.incomplete ? "incomplete" : "ok", `你点的同步：${sync.all.length} 条消息，新消息 ${sync.inbound} 条`);
  }
  if (purpose === "draft") await writeDraft(cand, settings, { note: r.incomplete ? `他的会话可能没读全（${r.incomplete}），草稿按读到的内容写的` : "" });
}
function positionOf(c, settings) {
  const pos = settings.positions.find((p) => p.id === c.positionId) || settings.positions.find((p) => p.enabled) || settings.positions[0] || { prompt: "" };
  return c.promptSnap && c.promptSnap !== pos.prompt ? { ...pos, prompt: c.promptSnap } : pos;
}
function setDraft(userId, at, patch) {
  return db.update("candidates", userId, (c) => {
    if (!c) return null;
    if (!c.draft || at && c.draft.at !== at) return c;
    return { ...c, draft: { ...c.draft, ...patch }, updatedAt: Date.now() };
  });
}
async function writeDraft(cand, settings, { note = "" } = {}) {
  const c0 = await db.get("candidates", cand.userId);
  const d0 = c0 && c0.draft;
  if (!d0 || !["syncing", "writing"].includes(d0.state)) return;
  const at = d0.at;
  await setDraft(c0.userId, at, { state: "writing" });
  await setRunner({ phase: "ai", phaseInfo: `给 ${c0.nickname} 写回复草稿`, nextAt: 0 });
  try {
    const pos = positionOf(c0, settings);
    const msgs = (await db.byIndex("messages", "userId", c0.userId)).filter((m) => !(m.direction === "out" && m.sendState === "failed")).sort(byTime);
    const banned = hardBanned(settings, pos.prompt, c0.profile && c0.profile.desc, c0.sourceNote && c0.sourceNote.desc, msgs.map((m) => m && m.text));
    const build = (feedback) => {
      const ms = draftMessages(pos, c0, msgs, banned);
      if (feedback) ms.push({ role: "user", content: `上一条不能发：${feedback}。请重写，只输出 JSON。` });
      return ms;
    };
    let out = normalizeDraft(await aiJSON(chatCfg(settings), build(), settings));
    let chk = checkOutbound(out.message, { kind: "reply", bannedWords: banned, recruitGuard: settings.guardRecruit !== false });
    if (!chk.ok) {
      out = normalizeDraft(await aiJSON(chatCfg(settings), build(chk.problems.join("；")), settings));
      chk = checkOutbound(out.message, { kind: "reply", bannedWords: banned, recruitGuard: settings.guardRecruit !== false });
    }
    const warn = chk.ok ? "" : `这一条里有不能发的内容（${chk.problems.join("；")}），发之前要改掉`;
    const last = msgs[msgs.length - 1];
    await setDraft(c0.userId, at, { state: "ready", text: out.message, note: [note, out.note, warn].filter(Boolean).join("；"), error: "", basedOn: last ? last.id : 0 });
    await log("ai", c0.nickname, "draft", `AI 写好了回复草稿：「${clip(out.message, 40)}」`);
  } catch (e) {
    await setDraft(c0.userId, at, { state: "failed", error: `AI 没写出来：${e && e.message || e}` });
    await log("ai", c0.nickname, "draft_failed", String(e && e.message || e));
  }
}
async function runManualSend(cand, settings, gen) {
  const d = cand.draft;
  if (!d || d.state !== "sending") return;
  const at = d.at;
  const fail = (state, error) => setDraft(cand.userId, at, { state, error });
  if (cand.status === "do_not_contact") return fail("send_failed", "他已经设为「不再联系」，没有发");
  await setRunner({ phase: "reply", phaseInfo: `给 ${cand.nickname} 发你确认过的回复`, nextAt: 0 });
  const r = await readChatPage(cand, gen, { soft: true });
  if (r.aborted) return fail("send_failed", `没有发：没能打开他的会话（${r.why || "插件停下了"}）`);
  if (r.incomplete) return fail("send_failed", `没有发：他的会话没读全（${r.incomplete}），为了不发错这次先不发，可以再点一次发送`);
  const { sync } = r;
  if (sync.human) return fail("stale", "会话里有不是插件发的新消息（可能你在手机上回过他），这次没有发，看一下再决定");
  if (sync.all.some((m) => m.direction === "in" && (m.id || 0) > (d.basedOn || 0))) return fail("stale", "他又发了新消息，这次没有发，看一下再决定要不要改");
  const gate = canManualSend(sync.all);
  if (!gate.ok) return fail("send_failed", gate.why);
  if (quotaLeft("reply", await getCounters(), settings) <= 0) return fail("send_failed", `今天给联系人的私信到上限了（${settings.limits.replyPerDay} 条），没有发`);
  const pos = positionOf(cand, settings);
  const banned = hardBanned(settings, pos.prompt, cand.profile && cand.profile.desc, cand.sourceNote && cand.sourceNote.desc, sync.all.map((m) => m && m.text), d.text);
  const chk = checkOutbound(d.text, { kind: "reply", bannedWords: banned, recruitGuard: false });
  if (!chk.ok) return fail("send_failed", `这条不能发：${chk.problems.join("；")}`);
  const sent = await sendChatText(cand, d.text, "manual", r.tabId, settings, gen);
  if (sent.skipped) return fail("send_failed", `没有发：${sent.skipped}`);
  if (!sent.ok) return fail(sent.uncertain ? "unknown" : "send_failed", sent.reason || "没发成");
  const now = Date.now();
  const patch = { lastOutboundAt: now, needsCheck: false, replyDueAt: 0, readMisses: 0, writeFails: 0, inboxPreview: null };
  if (cand.status !== "interested") Object.assign(patch, { status: "chatting", aiRounds: 0, handledAt: 0, handoffReason: "" });
  await patchCandidate(cand.userId, patch);
  await setDraft(cand.userId, at, { state: "sent", sentAt: now, error: "" });
  await log("manual", cand.nickname, "manual_send", `你确认后发出：「${clip(d.text, 40)}」`);
  scheduleBadge();
  scheduleSync();
}
const SYNC_MODULES = {
  chat: { kind: "inbox", label: "同步私信" },
  like: { kind: "notice", module: "like", tabs: ["likes", "connections"], label: "同步点赞" },
  comment: { kind: "notice", module: "comment", tabs: ["mentions"], label: "同步评论" }
};
async function requestSync(module) {
  const t = SYNC_MODULES[module];
  if (!t) throw new Error("不认识要同步什么");
  const why = manualBlocked(await getRunner());
  if (why) throw new Error(`现在不能同步：${why}。先处理好再点`);
  const { label, ...task } = t;
  await queueManual(task);
  await log("control", label, "queued", "你在控制台点的");
  return { ok: true, state: "queued" };
}
async function requestChatSync(userId) {
  const c = await db.get("candidates", userId);
  if (!c) throw new Error("候选人不存在");
  if (!await contacted(c)) throw new Error("还没给他发过消息，没有对话可以同步");
  const why = manualBlocked(await getRunner());
  if (why) throw new Error(`现在不能同步：${why}。先处理好再点`);
  const { queue } = await getManual();
  if (!queue.some((x) => x.key === `chat:${userId}`)) await queueManual({ kind: "chat", userId, purpose: "sync" });
  return { ok: true };
}
async function requestDraft(userId) {
  const c = await db.get("candidates", userId);
  if (!c) throw new Error("候选人不存在");
  if (!await contacted(c)) throw new Error("还没给他发过消息，没有可以接着聊的对话");
  if (c.status === "do_not_contact") throw new Error("他已经设为「不再联系」");
  if (c.draft && c.draft.state === "sending") throw new Error("上一条还在发，等一下");
  const settings = await getSettings();
  if (!aiUsable(chatCfg(settings))) throw new Error("还没配置好 AI，先在设置页「AI 帮手」里填好");
  await patchCandidate(userId, { draft: { state: "syncing", at: Date.now(), text: "", note: "", error: "", basedOn: 0 } }, { dirty: false });
  const blocked = manualBlocked(await getRunner());
  if (blocked) {
    writeDraft(c, settings, { note: `${blocked}，没能先同步他的会话，按插件里记下的聊天记录写的` }).catch(() => {
    });
    return { ok: true };
  }
  await queueManual({ kind: "chat", userId, purpose: "draft" });
  return { ok: true };
}
async function discardDraft(userId) {
  const c = await db.get("candidates", userId);
  if (!c) throw new Error("候选人不存在");
  const { queue, running } = await getManual();
  if (running === `send:${userId}`) throw new Error("正在发，没法取消了");
  await removeManual(`send:${userId}`);
  if (queue.some((x) => x.key === `chat:${userId}` && x.purpose === "draft")) await removeManual(`chat:${userId}`);
  const patch = { draft: null };
  if (c.status === "chatting" && !c.replyDueAt) {
    const last = (await db.byIndex("messages", "userId", userId)).filter((m) => m.direction === "in" || COMMITTED_SEND_STATES.includes(m.sendState)).sort(byTime).pop();
    if (last && last.direction === "in") patch.replyDueAt = Date.now() + replyDelayMs(await getSettings());
  }
  await patchCandidate(userId, patch, { dirty: false });
  return { ok: true };
}
async function requestSend(userId, text) {
  const c = await db.get("candidates", userId);
  if (!c) throw new Error("候选人不存在");
  const t = String(text || "").trim();
  if (!t) throw new Error("要发的内容是空的");
  if (c.status === "do_not_contact") throw new Error("他已经设为「不再联系」，不能发");
  if (c.draft && c.draft.state === "sending") throw new Error("上一条还在发，等一下");
  const settings = await getSettings();
  const msgs = (await db.byIndex("messages", "userId", userId)).sort(byTime);
  const pos = positionOf(c, settings);
  const banned = hardBanned(settings, pos.prompt, c.profile && c.profile.desc, c.sourceNote && c.sourceNote.desc, msgs.map((m) => m && m.text), t);
  const chk = checkOutbound(t, { kind: "reply", bannedWords: banned, recruitGuard: false });
  if (!chk.ok) throw new Error(`这条不能发：${chk.problems.join("；")}。改一下再发`);
  const gate = canManualSend(msgs);
  if (!gate.ok) throw new Error(gate.why);
  const counters = await getCounters();
  if (quotaLeft("reply", counters, settings) <= 0) {
    throw new Error(`今天给联系人的私信已经发了 ${counters.reply || 0} 条，到了每天 ${settings.limits.replyPerDay} 条的上限。明天再发，或者到设置 ③ 里调高`);
  }
  const why = manualBlocked(await getRunner());
  if (why) throw new Error(`现在不能发：${why}。先处理好再发`);
  const d = c.draft || {};
  const last = msgs[msgs.length - 1];
  const basedOn = d.state === "ready" && d.basedOn ? d.basedOn : last ? last.id : 0;
  await patchCandidate(userId, { draft: { ...d, state: "sending", text: t, error: "", at: d.at || Date.now(), basedOn } }, { dirty: false });
  await queueManual({ kind: "send", userId });
  await log("manual", c.nickname, "queued", `你点了发送：「${clip(t, 40)}」`);
  return { ok: true };
}
async function cancelManualSends(reason) {
  const { queue, running } = await getManual();
  const sends = queue.filter((x) => x.kind === "send" && x.key !== running);
  if (!sends.length) return;
  await changeManual((m) => ({ ...m, queue: m.queue.filter((x) => !sends.some((y) => y.key === x.key)) }));
  for (const t of sends) {
    await db.update("candidates", t.userId, (c) => c && c.draft && c.draft.state === "sending" ? { ...c, draft: { ...c.draft, state: "send_failed", error: reason } } : c || null).catch(() => {
    });
  }
}
async function listChats({ q, limit = 300 } = {}) {
  const enabled = await enabledPositions();
  const k = String(q || "").trim().toLowerCase();
  const items = [];
  for (const c of await db.all("candidates")) {
    if (!c.greetedAt && !c.chatUrl) continue;
    if (k && ![c.nickname, c.userId, c.profile && c.profile.redId].some((v) => v && String(v).toLowerCase().includes(k))) continue;
    const msgs = (await db.byIndex("messages", "userId", c.userId)).filter((m) => m.direction === "in" || COMMITTED_SEND_STATES.includes(m.sendState)).sort(byTime);
    const last = msgs[msgs.length - 1];
    const nm = hasNewMessage(c, enabled) ? { text: c.inboxPreview.text, timeText: c.inboxPreview.timeText || "" } : null;
    items.push({
      userId: c.userId,
      nickname: c.nickname || "",
      avatar: okAvatar(c.avatar),
      status: c.status,
      lastText: last ? clip(last.text, 60) : "",
      lastDir: last ? last.direction : "",
      lastAt: Math.max(last && last.at || 0, c.lastInboundAt || 0, c.lastOutboundAt || 0, c.greetedAt || 0, nm ? c.inboxPreview.at || 0 : 0),
      newMsg: nm,
      draftState: c.draft ? c.draft.state || "" : "",
      handledAt: c.handledAt || 0,
      aiRounds: c.aiRounds || 0
    });
  }
  items.sort((a, b) => Number(!!b.newMsg) - Number(!!a.newMsg) || b.lastAt - a.lastAt);
  return { total: items.length, items: items.slice(0, limit) };
}
async function modulesState(runner) {
  const { queue, running } = await getManual();
  const runningItem = queue.find((x) => x.key === running);
  const chatsPending = queue.filter((x) => x.kind === "chat" && x.purpose === "sync").length;
  const chatState = running === "inbox" || runningItem && runningItem.kind === "chat" && runningItem.purpose === "sync" ? "running" : queue.some((x) => x.kind === "inbox") || chatsPending ? "queued" : "idle";
  const st = (key) => running === key ? "running" : queue.some((x) => x.key === key) ? "queued" : "idle";
  return {
    chat: { state: chatState, lastAt: runner.lastInboxAt || 0, pending: chatsPending },
    like: { state: st("notice:like"), lastAt: runner.lastLikesNoticeAt || 0 },
    comment: { state: st("notice:comment"), lastAt: runner.lastMentionsNoticeAt || 0 },
    blocked: manualBlocked(runner)
  };
}
async function runChatCheck(cand, settings, gen) {
  const handsOff = changedByHuman(await db.get("candidates", cand.userId), cand);
  if (handsOff) return log("chat", cand.nickname, "skip", `${handsOff}，不再打开他的会话`);
  await setRunner({ phase: "chat", phaseInfo: `${cand.nickname} 的私信`, nextAt: 0 });
  const r = await readChatPage(cand, gen);
  if (r.aborted) return;
  const { sync } = r;
  if (sync.human) return markHumanReplied(cand);
  await applyChatSync(cand, sync, settings);
}
async function applyChatSync(cand, sync, settings) {
  const last = sync.all[sync.all.length - 1];
  const patch = { needsCheck: false, lastCheckAt: Date.now(), chatUrl: cand.chatUrl || chatUrl(cand.userId) };
  if (sync.lastDirection === "in") {
    const lastIn = [...sync.all].reverse().find((m) => m.direction === "in");
    patch.status = "chatting";
    if (sync.inbound > 0 || !cand.lastInboundAt) {
      patch.lastInboundAt = Date.now();
      patch.lastInboundText = lastIn ? clip(lastIn.text, 300) : "";
    }
    patch.replyDueAt = cand.replyDueAt > Date.now() ? cand.replyDueAt : Date.now() + replyDelayMs(settings);
  } else if (last && last.direction === "out") {
    patch.replyDueAt = 0;
  } else if (cand.greetedAt && Date.now() - cand.greetedAt > settings.noReplyDays * 864e5) {
    patch.status = "no_reply";
  }
  await patchCandidate(cand.userId, patch, { dirty: true, guard: cand });
  await log("chat", cand.nickname, "ok", `${sync.all.length} 条消息，新消息 ${sync.inbound} 条`);
  scheduleSync();
}
async function generateReply(pos, cand, history, round, settings) {
  if (cand.promptSnap && cand.promptSnap !== pos.prompt) pos = { ...pos, prompt: cand.promptSnap };
  const banned = hardBanned(settings, pos.prompt, cand.profile && cand.profile.desc, cand.sourceNote && cand.sourceNote.desc, (history || []).map((m) => m && m.text));
  const build = (feedback) => {
    const messages = replyMessages(pos, cand, history, round, settings.maxAiRounds, String(settings.handoffRules || "").split("\n").filter(Boolean), banned);
    if (feedback) messages.push({ role: "user", content: `上一条回复不能发：${feedback}。请重写，只输出 JSON。` });
    return messages;
  };
  let out = normalizeReply(await aiJSON(chatCfg(settings), build(""), settings));
  if (!out.message || out.handoff) return out;
  let chk = checkOutbound(out.message, { kind: "reply", bannedWords: banned, recruitGuard: settings.guardRecruit !== false });
  if (!chk.ok) {
    await log("ai", cand.nickname, "reply_reject", chk.problems.join("；"));
    out = normalizeReply(await aiJSON(chatCfg(settings), build(chk.problems.join("；")), settings));
    chk = checkOutbound(out.message || "", { kind: "reply", bannedWords: banned, recruitGuard: settings.guardRecruit !== false });
    if (!chk.ok) return { ...out, message: null, handoff: true, handoffReason: "回复没过规则检查：" + chk.problems.join("；") };
  }
  return out;
}
async function runReply(pos, cand, settings, gen) {
  const handsOff = changedByHuman(await db.get("candidates", cand.userId), cand);
  if (handsOff) return log("reply", cand.nickname, "skip", `${handsOff}，不再打开他的会话`);
  await setRunner({ phase: "reply", phaseInfo: cand.nickname, nextAt: 0 });
  const r = await readChatPage(cand, gen);
  if (r.aborted) return;
  const { sync, tabId } = r;
  if (sync.inbound > 0) {
    const lastIn = [...sync.all].reverse().find((m) => m.direction === "in");
    await patchCandidate(cand.userId, { lastInboundAt: Date.now(), lastInboundText: lastIn ? clip(lastIn.text, 300) : "" }, { guard: cand });
  }
  if (sync.human) return markHumanReplied(cand);
  if (sync.lastDirection !== "in") {
    await patchCandidate(cand.userId, { replyDueAt: 0, needsCheck: false }, { guard: cand });
    return log("reply", cand.nickname, "skip", "最新一条不是对方发的，不用回复");
  }
  if ((cand.aiRounds || 0) >= settings.maxAiRounds) return runHandoff(cand, `已经回了 ${cand.aiRounds} 条消息，达到上限`);
  await setRunner({ phase: "ai", phaseInfo: `给 ${cand.nickname} 写回复（第 ${(cand.aiRounds || 0) + 1} 条）`, nextAt: 0 });
  let out;
  try {
    const history = sync.all.filter((m) => !(m.direction === "out" && m.sendState === "failed"));
    out = await generateReply(pos, cand, history, cand.aiRounds || 0, settings);
    await setRunner({ aiErrStreak: 0 });
  } catch (e) {
    if (await aiFailed(e)) return;
    return aiCouldNotWrite(cand, "reply", e);
  }
  const base = {
    summary: out.summary || cand.summary || "",
    nextStep: out.nextStep || cand.nextStep || "",
    intent: out.intent,
    replyDueAt: 0,
    needsCheck: false
  };
  if (sync.inbound > 0) {
    const lastIn = [...sync.all].reverse().find((m) => m.direction === "in");
    base.lastInboundAt = Date.now();
    base.lastInboundText = lastIn ? clip(lastIn.text, 300) : "";
  }
  if (out.intent === "not_interested") {
    await patchCandidate(cand.userId, { ...base, status: "not_interested" }, { guard: cand });
    return log("reply", cand.nickname, "not_interested", out.summary || "");
  }
  if (out.handoff || !out.message) {
    const status = out.intent === "interested" ? "interested" : "needs_human";
    await markNeedsHuman(cand, out.handoffReason || "AI 判断需要人工接手", { ...base, status });
    return;
  }
  const nowCand = await db.get("candidates", cand.userId);
  if (draftBusy(nowCand)) {
    await patchCandidate(cand.userId, { ...base, replyDueAt: 0 }, { guard: cand });
    return log("reply", cand.nickname, "skip", "你正在控制台给他写回复，AI 这次不发");
  }
  const sent = await sendChatText(cand, out.message, "reply", tabId, settings, gen);
  if (sent.skipped) {
    if (!sent.handedOff && !sent.superseded) await patchCandidate(cand.userId, { replyDueAt: Date.now() + replyDelayMs(settings) }, { guard: cand });
    return log("reply", cand.nickname, "skip", `${sent.skipped}，这次不回复`);
  }
  if (!sent.ok) return;
  const rounds = (cand.aiRounds || 0) + 1;
  const after = {
    ...base,
    aiRounds: rounds,
    lastOutboundAt: Date.now(),
    writeFails: 0
  };
  if (out.intent === "needs_human") {
    await markNeedsHuman(cand, out.handoffReason || "AI 判断需要人工接手", after);
  } else if (out.intent === "interested") {
    const fresh = await db.get("candidates", cand.userId);
    const why = changedByHuman(fresh, cand);
    await patchCandidate(cand.userId, { ...after, status: "interested", handoffReason: "对方有意向", handledAt: 0 }, { guard: cand });
    if (why) return log("reply", cand.nickname, "ok", `第 ${rounds} 条：「${clip(out.message, 40)}」（${why}，不再提醒）`);
    scheduleBadge();
    notify(`interested-${cand.userId}`, `有意向：${cand.nickname}`, out.summary || "对方表示有兴趣，请接手跟进");
    notifyFeishu(
      `🎉 有意向：${cand.nickname}`,
      `**对话摘要**：${mdSafe(out.summary) || "（无）"}

**建议下一步**：${mdSafe(out.nextStep) || "（无）"}

主页：https://www.xiaohongshu.com/user/profile/${encodeURIComponent(cand.userId)}`,
      [],
      "green"
    ).catch(() => {
    });
  } else {
    await patchCandidate(cand.userId, { ...after, status: "chatting" }, { guard: cand });
  }
  await log("reply", cand.nickname, "ok", `第 ${rounds} 条：「${clip(out.message, 40)}」`);
  scheduleSync();
}
let syncing = false;
let syncTimer = null;
function scheduleSync(ms = 15e3) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncFeishu().catch(() => {
  }), ms);
}
async function getSyncState() {
  const { sync } = await chrome.storage.local.get("sync");
  return { lastSyncAt: 0, lastError: "", lastErrorAt: 0, errors: 0, synced: 0, ...sync || {} };
}
const setSyncState = async (patch) => chrome.storage.local.set({ sync: { ...await getSyncState(), ...patch } });
function shouldSync(c, settings) {
  if (c.feishuRecordId) return true;
  if (c.screen && c.screen.stage === "title" && c.status === "screened_reject" && !settings.feishu.syncTitleRejects) return false;
  return true;
}
async function clearDirty(c, extra = {}) {
  await db.update("candidates", c.userId, (cur) => {
    if (!cur) return null;
    const next = { ...cur, ...extra };
    if (cur.feishuDirty === c.feishuDirty) delete next.feishuDirty;
    return next;
  });
}
async function syncFeishu({ force = false } = {}) {
  if (syncing) return { busy: true };
  const settings = await getSettings();
  if (!feishuReady(settings.feishu)) return { skipped: "还没有配置飞书（应用 ID、应用密码、表格链接）" };
  const st = await getSyncState();
  if (!force && st.errors && Date.now() - st.lastErrorAt < Math.min(30, 2 ** st.errors) * 6e4) return { skipped: "上次同步失败，稍后重试" };
  syncing = true;
  let created = 0, updated = 0;
  try {
    const fs = createFeishu(settings.feishu);
    const fieldNames = new Set((await fs.listFields()).map((f) => f.field_name));
    const posName = (id) => (settings.positions.find((p) => p.id === id) || {}).name || "";
    const pick = (fields) => Object.fromEntries(Object.entries(fields).filter(([k]) => fieldNames.has(k)));
    for (let round = 0; round < 10; round++) {
      const dirty = await db.withIndex("candidates", "feishuDirty", 200);
      if (!dirty.length) break;
      const toCreate = [], toUpdate = [];
      for (const c of dirty) {
        if (!shouldSync(c, settings)) {
          await clearDirty(c);
          continue;
        }
        const fields = pick(candidateFields(c, posName(c.positionId)));
        if (c.feishuRecordId) toUpdate.push({ c, rec: { record_id: c.feishuRecordId, fields } });
        else toCreate.push({ c, fields });
      }
      for (let i = 0; i < toCreate.length; i += 100) {
        const chunk = toCreate.slice(i, i + 100);
        const d = await fs.batchCreate(chunk.map((x) => x.fields));
        const recs = d.records || [];
        for (let k = 0; k < chunk.length; k++) {
          if (recs[k] && recs[k].record_id) await clearDirty(chunk[k].c, { feishuRecordId: recs[k].record_id });
        }
        created += recs.length;
      }
      for (let i = 0; i < toUpdate.length; i += 100) {
        const chunk = toUpdate.slice(i, i + 100);
        try {
          await fs.batchUpdate(chunk.map((x) => x.rec));
          for (const x of chunk) await clearDirty(x.c);
          updated += chunk.length;
        } catch (e) {
          if (!(e instanceof FeishuError) || !/RecordIdNotFound|not found|1254043/i.test(`${e.code} ${e.message}`)) throw e;
          for (const x of chunk) {
            try {
              await fs.batchUpdate([x.rec]);
              await clearDirty(x.c);
              updated++;
            } catch (e2) {
              await db.update("candidates", x.c.userId, (cur) => cur ? { ...cur, feishuRecordId: "" } : null);
            }
          }
        }
      }
      if (dirty.length < 200) break;
    }
    await setSyncState({ lastSyncAt: Date.now(), lastError: "", errors: 0, synced: (st.synced || 0) + created + updated });
    if (created || updated) await log("feishu", "多维表格", "ok", `新增 ${created} 行，更新 ${updated} 行`);
    return { ok: true, created, updated };
  } catch (e) {
    await setSyncState({ lastError: e.message, lastErrorAt: Date.now(), errors: (st.errors || 0) + 1 });
    await log("feishu", "多维表格", "error", e.message);
    return { error: e.message };
  } finally {
    syncing = false;
  }
}
const LOCAL_SAVE_EVERY_MS = 5 * 60 * 1e3;
let savingLocal = false;
let localDirtyKnown = false;
async function getLocalState() {
  const { localSave } = await chrome.storage.local.get("localSave");
  return { dirtyAt: 0, lastSavedAt: 0, lastError: "", lastErrorAt: 0, path: "", rows: 0, downloadId: null, ...localSave || {} };
}
const setLocalState = async (patch) => chrome.storage.local.set({ localSave: { ...await getLocalState(), ...patch } });
async function markLocalDirty() {
  if (localDirtyKnown) return;
  localDirtyKnown = true;
  const st = await getLocalState();
  if (!(st.dirtyAt > st.lastSavedAt)) await setLocalState({ dirtyAt: Date.now() });
}
let pendingFilename = null;
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (item.byExtensionId === chrome.runtime.id && pendingFilename) {
    suggest({ filename: pendingFilename, conflictAction: "overwrite" });
  }
});
async function writeFile(path, text, mime) {
  pendingFilename = path;
  let item = null;
  try {
    await chrome.downloads.setUiOptions({ enabled: false }).catch(() => {
    });
    const id2 = await chrome.downloads.download({ url: textDataUrl(text, `${mime};charset=utf-8`), filename: path, conflictAction: "overwrite", saveAs: false });
    const end = Date.now() + 3e4;
    while (Date.now() < end) {
      [item] = await chrome.downloads.search({ id: id2 });
      if (!item || item.state !== "in_progress") break;
      await sleep(300);
    }
  } finally {
    pendingFilename = null;
    await chrome.downloads.setUiOptions({ enabled: true }).catch(() => {
    });
  }
  const id = item && item.id;
  if (!item) throw new Error("写文件失败：下载记录不见了");
  if (item.state !== "complete") throw new Error("写文件失败：" + (item.error || item.state) + "（下载目录所在的硬盘没接上，或者没有写入权限？）");
  if (!item.filename.replace(/\\/g, "/").endsWith("/" + path)) {
    await chrome.downloads.removeFile(id).catch(() => {
    });
    await chrome.downloads.erase({ id }).catch(() => {
    });
    throw new Error(`文件名被改成了「${item.filename}」，可能是别的下载类插件改的。请暂时停用其他下载类插件后再试`);
  }
  const olds = await chrome.downloads.search({ filename: item.filename }).catch(() => []);
  for (const o of olds) if (o.id !== id) await chrome.downloads.erase({ id: o.id }).catch(() => {
  });
  return item;
}
function localFileNames(folder, now = new Date(), manual = false) {
  const p2 = (n) => String(n).padStart(2, "0");
  const stamp = today(now) + (manual ? `-${p2(now.getHours())}${p2(now.getMinutes())}` : "");
  return { csv: `${folder}/候选人-${stamp}.csv`, json: `${folder}/候选人-完整数据-${stamp}.json` };
}
async function saveLocal({ force = false, manual = false } = {}) {
  const settings = await getSettings();
  if (!settings.local.enabled && !force) return { skipped: "没有开启本地保存" };
  if (savingLocal) return { busy: true };
  const st = await getLocalState();
  if (!force && !(st.dirtyAt > st.lastSavedAt)) return { skipped: "没有新数据" };
  savingLocal = true;
  localDirtyKnown = false;
  const startedAt = Date.now();
  try {
    const all = await db.all("candidates");
    const rows = all.filter((c) => shouldSync(c, settings));
    const posName = (id) => (settings.positions.find((p) => p.id === id) || {}).name || "";
    const names = localFileNames(settings.local.folder, new Date(startedAt), manual);
    const csv = await writeFile(names.csv, candidatesCSV(rows, posName), "text/csv");
    await writeFile(names.json, JSON.stringify({ exportedAt: (new Date()).toISOString(), positions: settings.positions, candidates: all }, null, 1), "application/json");
    await setLocalState({ lastSavedAt: startedAt, path: csv.filename, rows: rows.length, downloadId: csv.id, lastError: "", lastErrorAt: 0 });
    return { ok: true, path: csv.filename, rows: rows.length };
  } catch (e) {
    await setLocalState({ lastError: e.message, lastErrorAt: Date.now() });
    await log("local", "本地保存", "error", e.message);
    return { error: e.message };
  } finally {
    savingLocal = false;
  }
}
async function maybeSaveLocal() {
  const settings = await getSettings();
  if (!settings.local.enabled) return;
  const st = await getLocalState();
  if (st.dirtyAt > st.lastSavedAt && Date.now() - st.lastSavedAt > LOCAL_SAVE_EVERY_MS) await saveLocal();
}
async function statusCounts() {
  const out = {};
  for (const s of Object.keys(STATUS_TEXT)) out[s] = await db.countByIndex("candidates", "status", s);
  return out;
}
const CLEAN_PAUSE = ["all", "candidates", "chat", "like", "comment", "browse"];
const COUNTER_LABEL = { greet: "打招呼", reply: "联系人私信", like: "点赞", comment: "评论", profile: "看主页", note: "看帖子", search: "搜索" };
async function cleanStats() {
  const [all, messages, logCount2, counters, positions] = await Promise.all([
    db.all("candidates"),
    db.all("messages"),
    db.count("actions"),
    getCounters(),
    db.all("positions")
  ]);
  const liked = all.filter((c) => c.like).length;
  const responses = all.reduce((n, c) => n + (c.likeResponses || []).length, 0);
  const chatters = all.filter(chatted).length;
  const commenters = all.filter((c) => c.comment).length;
  const interactions = all.reduce((n, c) => n + (c.interactions || []).length, 0);
  const profiles = all.filter((c) => c.profile).length;
  const notes = all.filter((c) => c.sourceNote).length;
  const examples = positions.reduce((n, p) => n + Object.keys(p.examples || {}).length, 0);
  const used = ["greet", "reply", "like", "comment", "profile", "note", "search"].filter((k) => counters[k]);
  const item = (n, text) => ({ n, text });
  return {
    items: {
      like: item(liked + responses, `${liked} 人点过赞${responses ? ` · 对方回应 ${responses} 条` : ""}`),
      chat: item(chatters + messages.length, `${chatters} 个联系人 · ${messages.length} 条私信`),
      comment: item(commenters + interactions, `${commenters} 人评论过${interactions ? ` · 互动 ${interactions} 条` : ""}`),
      browse: item(profiles + notes + examples, `看过主页 ${profiles} 人 · 读过帖子 ${notes} 篇${examples ? ` · 样例主页 ${examples} 个` : ""}`),
      candidates: item(all.length, `${all.length} 人`),
      logs: item(logCount2, `${logCount2} 条`),
      counters: item(used.length, used.length ? used.map((k) => `${COUNTER_LABEL[k]} ${counters[k]}`).join(" · ") : "今天还没有操作")
    },
    running: isActive(await getRunner())
  };
}
async function cleanData(scope) {
  if (scope !== "all" && !CLEAN_KEYS.includes(scope)) throw new Error("未知的清理项目");
  const all = await db.all("candidates");
  const msgCount = await db.count("messages");
  const logTotal = await db.count("actions");
  let paused = false;
  if (CLEAN_PAUSE.includes(scope)) {
    const r = await getRunner();
    if (isActive(r)) {
      await setRunner({ paused: true, pauseKind: "user", pauseReason: "清理数据前自动暂停", phase: "idle", phaseInfo: "", nextAt: 0 });
      paused = true;
    }
    if (["all", "candidates", "chat"].includes(scope)) {
      await changeManual((m) => {
        const drop = (kind) => scope !== "chat" || ["chat", "send"].includes(kind);
        return { ...m, queue: m.queue.filter((t) => !drop(t.kind)), running: drop(String(m.running || "").split(":")[0]) ? "" : m.running };
      });
    }
    cleaning = true;
    if (paused) await sleep(1e3);
  }
  const summary = [];
  try {
    if (scope === "all" || scope === "candidates") {
      await Promise.all([db.clear("candidates"), db.clear("messages"), db.clear("positions")]);
      summary.push(`候选人 ${all.length} 人、私信 ${msgCount} 条`);
      if (scope === "all") {
        await Promise.all([db.clear("actions"), db.clear("counters")]);
        summary.push(`运行记录 ${logTotal} 条、每日计数`);
        await setSyncState({ lastSyncAt: 0, lastError: "", lastErrorAt: 0, errors: 0, synced: 0 });
      }
      repliedCache = { at: 0, day: "", n: 0, fresh: [] };
    } else if (scope === "chat") {
      const markCount = all.filter((c) => ["greeted", "no_reply", "chatting"].includes(c.status)).length;
      const changed = cleanCandidates(all, "chat");
      await db.clear("messages");
      await db.putMany("candidates", changed);
      summary.push(`私信 ${msgCount} 条`);
      if (markCount) summary.push(`${markCount} 人标为「人工已接手」`);
      repliedCache = { at: 0, day: "", n: 0, fresh: [] };
    } else if (scope === "like" || scope === "comment" || scope === "browse") {
      const changed = cleanCandidates(all, scope);
      await db.putMany("candidates", changed);
      if (scope === "browse") {
        await Promise.all((await db.all("positions")).map((p) => db.put("positions", { ...p, examples: {} })));
      }
      if (scope === "like") await setLikeFailStreak(() => 0);
      if (scope === "comment") await setFailStreak("commentFailStreak", () => 0);
      summary.push(`${changed.length} 人的${{ like: "点赞记录", comment: "评论记录", browse: "主页和帖子数据" }[scope]}`);
    } else if (scope === "logs") {
      await db.clear("actions");
      summary.push(`运行记录 ${logTotal} 条`);
    } else if (scope === "counters") {
      await db.del("counters", today());
      summary.push("今天的计数已清零");
    }
  } finally {
    cleaning = false;
  }
  const reset = { errStreak: 0, aiErrStreak: 0 };
  if (["all", "candidates", "chat"].includes(scope)) Object.assign(reset, { lastInboxAt: 0 });
  if (["all", "candidates", "comment"].includes(scope)) Object.assign(reset, { lastNoticeAt: 0, commentNextAt: 0 });
  if (["all", "candidates", "like"].includes(scope)) reset.lastLikesNoticeAt = 0;
  if (scope === "all" || scope === "candidates") Object.assign(reset, { lastMentionsNoticeAt: 0, sinceRest: 0 });
  await setRunner(reset);
  const text = summary.join("，") || "没有需要清理的数据";
  const name = scope === "all" ? "全部数据" : CLEAN_ITEMS.find((x) => x.key === scope).name;
  await log("control", "清理数据", "ok", `${name}：${text}`);
  return { ok: true, scope, text, paused };
}
let repliedCache = { at: 0, day: "", n: 0, fresh: [] };
const hasNewMessage = (c, enabled) => !!(c.needsCheck && c.inboxPreview && !c.inboxPreview.mine && WATCHED_STATUSES.includes(c.status) && (!enabled || enabled.has(c.positionId)));
const enabledPositions = async () => new Set((await getSettings()).positions.filter((p) => p.enabled).map((p) => p.id));
async function waitingCount() {
  const lists = await Promise.all(WAITING_STATUSES.map((s) => db.byIndex("candidates", "status", s)));
  return lists.flat().filter(isWaiting).length;
}
async function peopleStats() {
  const waiting = await waitingCount();
  if (Date.now() - repliedCache.at > 5e3 || repliedCache.day !== today()) {
    const start2 = new Date();
    start2.setHours(0, 0, 0, 0);
    const all = await db.all("candidates");
    repliedCache = {
      at: Date.now(),
      day: today(),
      n: all.filter((c) => (c.lastInboundAt || 0) >= start2.getTime()).length,
      fresh: ((enabled) => all.filter((c) => hasNewMessage(c, enabled)))(await enabledPositions()).sort((a, b) => (b.inboxPreview.at || 0) - (a.inboxPreview.at || 0)).map((c) => ({ userId: c.userId, nickname: c.nickname, text: c.inboxPreview.text, timeText: c.inboxPreview.timeText, at: c.inboxPreview.at || 0 }))
    };
  }
  return { replied: repliedCache.n, waiting, newMessages: repliedCache.fresh };
}
async function goalOf(settings) {
  const pos = settings.positions.find((p) => p.enabled);
  if (!pos || !pos.target) return { target: 0, interested: 0, reached: false };
  const interested = (await db.byIndex("candidates", "status", "interested")).filter((c) => c.positionId === pos.id).length;
  return { target: pos.target, interested, reached: interested >= pos.target, engage: engageOn(settings) };
}
async function statusSnapshot() {
  const [runner, settings, counters, counts, sync, pending, local, people] = await Promise.all([
    getRunner(),
    getSettings(),
    getCounters(),
    statusCounts(),
    getSyncState(),
    db.withIndex("candidates", "feishuDirty", 1e3),
    getLocalState(),
    peopleStats()
  ]);
  return {
    runner: { ...runner, pumping },
    limits: settings.limits,
    mode: settings.mode,
    novice: settings.novice.enabled,
    switches: { greet: settings.mode === "auto", like: settings.like.enabled, comment: settings.comment.enabled },
    positions: settings.positions.map((p) => ({ id: p.id, name: p.name, enabled: p.enabled })),
    configProblem: configProblem(settings),
    aiOn: aiUsable(settings.ai.screen),
    feishuReady: feishuReady(settings.feishu),
    feishuBaseUrl: settings.feishu.baseUrl,
    counters: { ...counters, replied: people.replied },
    counts,
    waiting: people.waiting,
    newMessages: people.newMessages,
    workHours: settings.workHours,
    goal: await goalOf(settings, counts),
    sync: {
      ...sync,
      lastNotifyError: settings.feishu.notifyId ? sync.lastNotifyError || "" : "",
      pending: pending.filter((c) => shouldSync(c, settings)).length,
      syncing
    },
    local: { ...local, enabled: settings.local.enabled, folder: settings.local.folder, dirty: local.dirtyAt > local.lastSavedAt, saving: savingLocal },
    today: today(),
    modules: await modulesState(runner)
  };
}
const LIKE_DONE = ["liked", "already", "unknown", "failed", "gone"];
async function listEngagements({ limit = 500, skipped = false } = {}) {
  const items = [];
  const tokenOf = (c, noteId) => (c.source && c.source.noteId === noteId ? c.source.noteToken : (c.profile && c.profile.notes || []).find((n) => n.id === noteId)?.token) || "";
  for (const c of await db.all("candidates")) {
    const who = { userId: c.userId, nickname: c.nickname || "" };
    const l = c.like;
    if (l && (skipped || LIKE_DONE.includes(l.state))) {
      items.push({
        ...who,
        type: "like",
        state: l.state,
        at: l.at || 0,
        noteId: l.noteId || "",
        noteToken: l.noteToken || tokenOf(c, l.noteId),
        noteTitle: l.noteTitle || "",
        reason: l.reason || "",
        responses: (c.likeResponses || []).map((x) => ({ kind: x.kind, text: x.text || "", at: x.at || 0 }))
      });
    }
    const m = c.comment;
    if (m && (skipped || m.text || !["skipped"].includes(m.state))) {
      items.push({
        ...who,
        type: m.kind === "reply" ? "reply" : "comment",
        state: m.state,
        at: m.at || 0,
        noteId: m.noteId || "",
        noteToken: m.noteToken || "",
        noteTitle: m.noteTitle || "",
        text: m.text || m.draft || "",
        replyTo: m.replyTo || null,
        reason: m.reason || "",
        active: c.userId === commentingId,
        interactions: (c.interactions || []).map((x) => ({ kind: x.kind, text: x.text || "", at: x.at || 0 })),
        warm: c.warm || null
      });
    }
  }
  items.sort((a, b) => b.at - a.at);
  const count = (f) => items.filter(f).length;
  return {
    items: items.slice(0, limit),
    total: items.length,
    likes: count((x) => x.type === "like"),
    comments: count((x) => x.type !== "like")
  };
}
const WAITING_STATUSES = ["needs_human", "interested"];
const isWaiting = (c) => WAITING_STATUSES.includes(c.status) && !c.handledAt;
async function listCandidates({ status, statuses, waiting, newMessage, positionId, q, limit = 300 } = {}) {
  let list = status ? await db.byIndex("candidates", "status", status) : await db.all("candidates");
  if (Array.isArray(statuses) && statuses.length) list = list.filter((c) => statuses.includes(c.status));
  if (waiting) list = list.filter(isWaiting);
  if (newMessage) {
    const enabled = await enabledPositions();
    list = list.filter((c) => hasNewMessage(c, enabled));
  }
  if (positionId) list = list.filter((c) => c.positionId === positionId);
  if (q) {
    const k = String(q).toLowerCase();
    list = list.filter((c) => [c.nickname, c.userId, c.profile && c.profile.redId, c.screen && c.screen.persona, c.source && c.source.noteTitle].some((v) => v && String(v).toLowerCase().includes(k)));
  }
  list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return { total: list.length, items: list.slice(0, limit) };
}
const MANUAL_STATUSES = ["qualified", "screened_reject", "maybe", "do_not_contact"];
async function contacted(c) {
  if (c.greetedAt || c.chatUrl) return true;
  const msgs = await db.byIndex("messages", "userId", c.userId);
  return msgs.some((m) => m.direction === "out" && COMMITTED_SEND_STATES.includes(m.sendState));
}
const AFTER_GREET_STATUSES = ["do_not_contact"];
async function setCandidateStatus(userId, status) {
  if (!MANUAL_STATUSES.includes(status)) throw new Error("不能手动改成这个状态");
  const cur = await db.get("candidates", userId);
  if (!cur) throw new Error("候选人不存在");
  if (await contacted(cur) && !AFTER_GREET_STATUSES.includes(status)) throw new Error("已经给这个人发过消息，只能改成「我来接手」或「不再联系」");
  const release = status === "qualified" && cur.warm && !cur.warm.dm ? { warm: { ...cur.warm, dm: true, reason: "你在控制台标为合适", at: Date.now() } } : {};
  const c = await patchCandidate(userId, { status, manualStatus: true, ...release, ...status === "do_not_contact" ? { needsCheck: false, replyDueAt: 0 } : {} });
  if (!c) throw new Error("候选人不存在");
  await log("manual", c.nickname, status, "控制台手动修改");
  scheduleSync(2e3);
  scheduleBadge();
  return c;
}
async function startNewRound(posId, oldPrompt, newPrompt) {
  const all = (await db.all("candidates")).filter((c) => c.positionId === posId);
  let kept = 0, rejudge = 0, retitle = 0;
  for (const c of all) {
    const touched = c.greetedAt || c.chatUrl || await contacted(c);
    if (touched) {
      if (!c.promptSnap && oldPrompt) {
        await patchCandidate(c.userId, { promptSnap: oldPrompt }, { dirty: false });
        kept++;
      }
      continue;
    }
    if (["qualified", "maybe"].includes(c.status) && c.profile) {
      await db.update("candidates", c.userId, (cur) => {
        if (!cur || !["qualified", "maybe"].includes(cur.status)) return cur;
        const next = { ...cur, status: "found", updatedAt: Date.now(), statusAt: Date.now(), feishuDirty: Date.now(), oldScreen: cur.screen };
        delete next.screen;
        delete next.aiFails;
        delete next.manualStatus;
        delete next.greetRetryAt;
        delete next.writeFails;
        delete next.warm;
        return next;
      });
      rejudge++;
    } else if (c.status === "found" && !c.profile && c.prescreen) {
      await db.update("candidates", c.userId, (cur) => {
        if (!cur || cur.status !== "found" || cur.profile) return cur;
        const next = { ...cur, updatedAt: Date.now() };
        delete next.prescreen;
        return next;
      });
      retitle++;
    }
  }
  markLocalDirty();
  repliedCache.at = 0;
  await log("control", "换了需求", "ok", `按新需求重新想搜索词；${rejudge} 人按新需求重新判断，${retitle} 人重新看标题；${kept} 个已经联系过的人按原来的需求聊完`);
  return { kept, rejudge, retitle };
}
async function dismissWaiting() {
  const list = (await Promise.all(WAITING_STATUSES.map((st) => db.byIndex("candidates", "status", st)))).flat().filter(isWaiting);
  for (const c of list) {
    await patchCandidate(c.userId, { handledAt: Date.now(), needsCheck: false, replyDueAt: 0, ...c.status === "needs_human" ? { status: "human_took_over" } : {} });
  }
  if (list.length) {
    await log("manual", "等你处理", "ok", `清除提醒：${list.length} 人标为已处理（${list.slice(0, 5).map((c) => c.nickname).join("、")}${list.length > 5 ? "…" : ""}）`);
    scheduleSync(2e3);
    scheduleBadge();
  }
  return { count: list.length };
}
async function takeOver(userId) {
  const cur = await db.get("candidates", userId);
  if (!cur) throw new Error("候选人不存在");
  if (cur.status !== "needs_human" && !await contacted(cur)) throw new Error("还没给这个人发过消息，不用接手");
  const patch = { handledAt: Date.now(), needsCheck: false, replyDueAt: 0 };
  if (cur.status !== "interested") {
    patch.status = "human_took_over";
    patch.handoffReason = "你在控制台点了「我来接手」";
  }
  const c = await patchCandidate(userId, patch);
  await log("manual", c.nickname, "human_took_over", "控制台：我来接手");
  scheduleSync(2e3);
  scheduleBadge();
  return c;
}
async function rescreen(userId) {
  const old = await db.get("candidates", userId);
  if (old && await contacted(old)) throw new Error("已经给这个人发过消息，不能再让 AI 重新判断");
  const c = await db.update("candidates", userId, (cur) => {
    if (!cur) return null;
    const next = { ...cur, status: "found", updatedAt: Date.now(), statusAt: Date.now() };
    delete next.screen;
    delete next.aiFails;
    delete next.warm;
    if (!cur.profile) delete next.sourceNote;
    return next;
  });
  if (!c) throw new Error("候选人不存在");
  markLocalDirty();
  await log("manual", c.nickname, "rescreen", "控制台：让 AI 重新判断");
  pump(false);
  return c;
}
async function testAi(which) {
  const settings = await getSettings();
  const cfg = which === "chat" ? aiReady(settings.ai.chat) ? settings.ai.chat : settings.ai.screen : settings.ai.screen;
  const t0 = Date.now();
  const out = await aiJSON(cfg, [
    { role: "system", content: "只输出 JSON。" },
    { role: "user", content: '请输出 {"ok":true,"reply":"用一句中文打个招呼"}' }
  ], settings);
  return { ok: true, ms: Date.now() - t0, model: cfg.model, out };
}
async function testFeishu() {
  const settings = await getSettings();
  const fs = createFeishu(settings.feishu);
  await fs.token(true);
  const res = { token: true };
  if (settings.feishu.appToken && settings.feishu.tableId) res.fields = (await fs.listFields()).length;
  if (settings.feishu.notifyId) {
    await notifyFeishu("小红助手：测试消息", "飞书通知配置正常。以后有人表达意向、需要人工处理，或者插件因为验证码等原因暂停时，会发到这里。", [], "blue");
    res.message = true;
  }
  return res;
}
let badgeTimer = null;
function scheduleBadge() {
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => updateBadge().catch(() => {
  }), 300);
}
async function updateBadge() {
  const r = await getRunner();
  const waiting = await waitingCount();
  const c = await getCounters();
  let text = "", color = "#ff2442", title = "小红助手";
  const blocked = r.paused && ["login", "verify", "limit", "error", "ai"].includes(r.pauseKind);
  if (blocked) {
    text = "!";
    color = "#d93025";
    title = (PAUSE_TITLE[r.pauseKind] || "已暂停") + "：" + r.pauseReason;
  } else if (waiting) {
    text = String(waiting);
    color = "#d93025";
    title = `有 ${waiting} 个人等你处理` + (r.paused ? "（已暂停）" : r.running ? "" : "（没在运行）");
  } else if (r.paused) {
    text = "||";
    color = "#888888";
    title = (PAUSE_TITLE[r.pauseKind] || "已暂停") + "：" + r.pauseReason;
  } else if (r.running) {
    text = "ON";
    color = "#18794e";
    title = `运行中 · 今天打招呼 ${c.greet || 0} 人，新找到 ${c.found || 0} 人`;
  }
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setTitle({ title });
}
async function start() {
  const r = await getRunner();
  await setRunner({ running: true, paused: false, pauseKind: null, pauseReason: "", errStreak: 0, aiErrStreak: 0, nextAt: 0 });
  await log("control", "开始/继续", "ok", r.paused ? `之前暂停原因：${r.pauseReason}` : "");
  if (r.paused && ["login", "verify", "limit", "error"].includes(r.pauseKind)) await hideWorker();
  pump(true);
}
async function handle(msg) {
  switch (msg && msg.type) {
    case "status":
      return statusSnapshot();
    case "start":
    case "resume":
      await start();
      return { ok: true };
    case "pause": {
      const r = await getRunner();
      if (r.paused) return { ok: true, already: r.pauseKind };
      await setRunner({ paused: true, pauseKind: "user", pauseReason: "已手动暂停", phase: "idle", nextAt: 0 });
      await cancelManualSends("你点了暂停，这条没有发");
      await log("control", "暂停", "ok");
      return { ok: true };
    }
    case "stop":
      await setRunner({ running: false, paused: false, pauseKind: null, pauseReason: "", phase: "idle", phaseInfo: "", nextAt: 0 });
      await cancelManualSends("你点了停止，这条没有发");
      await log("control", "停止", "ok");
      return { ok: true };
    case "getSettings":
      return { settings: await getSettings() };
    case "saveSettings": {
      const old = await getSettings();
      const s = normalizeSettings({ ...DEFAULT_SETTINGS, ...msg.settings || {} });
      await chrome.storage.local.set({ settings: s });
      const rounds = [];
      for (const p of s.positions) {
        const before = old.positions.find((x) => x.id === p.id);
        if (before && before.prompt.trim() && before.prompt.trim() !== p.prompt.trim()) rounds.push(await startNewRound(p.id, before.prompt, p.prompt));
      }
      if (old.feishu.notifyId !== s.feishu.notifyId || old.feishu.notifyType !== s.feishu.notifyType || old.feishu.appId !== s.feishu.appId || old.feishu.appSecret !== s.feishu.appSecret) {
        await setSyncState({ lastNotifyError: "", lastNotifyErrorAt: 0 });
      }
      const r = await getRunner();
      if (isActive(r) && ["offhours", "idle"].includes(r.phase) && r.nextAt > Date.now()) {
        await setRunner({ nextAt: 0 });
        pump(false);
      }
      if (rounds.length && aiUsable(s.ai.screen)) {
        for (const p of s.positions) {
          if (p.enabled && !(p.keywords && p.keywords.length)) planKeywords(p, s).catch((e) => log("ai", "生成搜索关键词", "error", e.message));
        }
      }
      return { ok: true, settings: s, newRound: rounds[0] || null };
    }
    case "keywordInfo":
    case "planKeywords": {
      const s = await getSettings();
      const pos = s.positions.find((p) => p.id === msg.positionId) || s.positions[0];
      if (!pos) throw new Error("还没有需求");
      if (msg.type === "planKeywords") {
        if (!aiUsable(s.ai.screen)) throw new Error("还没填好 AI，没法让 AI 想搜索词");
        if (!String(pos.prompt || "").trim()) throw new Error("还没写需求");
        await planKeywords(pos, s);
      }
      return keywordInfo(pos);
    }
    case "setSwitches": {
      const s = await getSettings();
      if (msg.greet === true && s.novice.enabled) throw new Error("新手保护模式下不会自动私信，请先在设置里关闭新手保护模式");
      const names = [];
      if (typeof msg.greet === "boolean") {
        s.mode = msg.greet ? "auto" : "screen_only";
        names.push(`私信${msg.greet ? "开" : "关"}`);
      }
      if (typeof msg.like === "boolean") {
        s.like = { ...s.like, enabled: msg.like };
        names.push(`点赞${msg.like ? "开" : "关"}`);
      }
      if (typeof msg.comment === "boolean") {
        s.comment = { ...s.comment, enabled: msg.comment };
        names.push(`评论${msg.comment ? "开" : "关"}`);
      }
      const saved = normalizeSettings(s);
      await chrome.storage.local.set({ settings: saved });
      if (names.length) await log("control", "开关", "ok", names.join("，"));
      const r = await getRunner();
      if (isActive(r) && ["offhours", "idle"].includes(r.phase) && r.nextAt > Date.now()) {
        await setRunner({ nextAt: 0 });
        pump(false);
      }
      return { ok: true, switches: { greet: saved.mode === "auto", like: saved.like.enabled, comment: saved.comment.enabled } };
    }
    case "newRound": {
      const settings = await getSettings();
      const pos = settings.positions.find((p) => p.id === msg.positionId) || settings.positions[0];
      if (!pos) throw new Error("没有需求");
      return { ok: true, ...await startNewRound(pos.id, String(msg.oldPrompt || ""), pos.prompt) };
    }
    case "listCandidates":
      return listCandidates(msg);
    case "listEngagements":
      return listEngagements(msg);
    case "getCandidate": {
      const c = await db.get("candidates", msg.userId);
      if (!c) throw new Error("候选人不存在");
      const messages = (await db.byIndex("messages", "userId", msg.userId)).sort(byTime);
      const settings = await getSettings();
      const counters = await getCounters();
      const gate = canManualSend(messages);
      const replyQuota = { used: counters.reply || 0, limit: settings.limits.replyPerDay };
      const canSend = c.status === "do_not_contact" ? { ok: false, why: "他已经设为「不再联系」" } : !gate.ok ? gate : replyQuota.used >= replyQuota.limit ? { ok: false, why: `今天给联系人的私信到上限了（${replyQuota.limit} 条），明天再发，或者到设置 ③ 里调高` } : { ok: true, why: "" };
      const { queue, running } = await getManual();
      const key = `chat:${c.userId}`;
      const chatSync = running === key ? "running" : queue.some((x) => x.key === key) ? "queued" : "idle";
      return {
        candidate: c,
        messages,
        contacted: await contacted(c),
        commentActive: c.userId === commentingId,
        draft: c.draft || null,
        canSend,
        replyQuota,
        chatSync
      };
    }
    case "listChats":
      return listChats(msg);
    case "syncModule":
      return requestSync(msg.module);
    case "syncChat":
      return requestChatSync(msg.userId);
    case "draftReply":
      return requestDraft(msg.userId);
    case "discardDraft":
      return discardDraft(msg.userId);
    case "sendDraft":
      return requestSend(msg.userId, msg.text);
    case "setCandidateStatus":
      return { ok: true, candidate: await setCandidateStatus(msg.userId, msg.status) };
    case "rescreen":
      return { ok: true, candidate: await rescreen(msg.userId) };
    case "takeOver":
      return { ok: true, candidate: await takeOver(msg.userId) };
    case "dismissWaiting":
      return { ok: true, ...await dismissWaiting() };
    case "log":
      return { items: await db.latest("actions", msg.limit || 200) };
    case "counters": {
      const days = [];
      for (let i = 0; i < (msg.days || 7); i++) days.push(await getCounters(today(new Date(Date.now() - i * 864e5))));
      return { days };
    }
    case "cleanStats":
      return cleanStats();
    case "cleanData":
      return cleanData(msg.scope);
    case "syncFeishu":
      return syncFeishu({ force: true });
    case "saveLocal":
      return saveLocal({ force: true, manual: true });
    case "openLocalFolder": {
      const st = await getLocalState();
      const [item] = st.downloadId != null ? await chrome.downloads.search({ id: st.downloadId }) : [];
      if (!item || !item.exists) throw new Error("还没保存过表格，或者文件被移走了。可以在 设置 → 数据保存 里点「立即保存」");
      chrome.downloads.show(item.id);
      return { ok: true, path: item.filename };
    }
    case "feishuInit": {
      const settings = await getSettings();
      return { ok: true, ...await createFeishu(settings.feishu).ensureFields() };
    }
    case "testFeishu":
      return testFeishu();
    case "testAi":
      return testAi(msg.which);
    case "focusWorker": {
      const r = await getRunner();
      const tab = r.workerTabId != null ? await chrome.tabs.get(r.workerTabId).catch(() => null) : null;
      if (!tab) {
        await chrome.tabs.create({ url: "https://www.xiaohongshu.com/", active: true });
        return { ok: true, opened: true };
      }
      await focusTab(tab.id);
      return { ok: true };
    }
    default:
      return { error: "unknown message" };
  }
}
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  handle(msg).then(reply, (e) => reply({ error: String(e && e.message || e) }));
  return true;
});
async function openOwnPage(path, hash = "") {
  await chrome.tabs.create({ url: chrome.runtime.getURL(path) + hash, active: true });
}
chrome.notifications.onClicked.addListener(async (id) => {
  const r = await getRunner();
  if (/^pause-(login|verify|limit|error)/.test(id) && r.workerTabId != null) return focusTab(r.workerTabId).catch(() => {
  });
  if (/^pause-(ai|config)/.test(id)) return openOwnPage("options.html", "#ai");
  if (/^(human|interested)-/.test(id)) return openOwnPage("console.html", "#waiting");
  return openOwnPage("console.html");
});
chrome.alarms.create("watchdog", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== "watchdog") return;
  pump();
  const pending = await db.withIndex("candidates", "feishuDirty", 1).catch(() => []);
  if (pending.length) syncFeishu().catch(() => {
  });
  maybeSaveLocal().catch(() => {
  });
  scheduleBadge();
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const r = await getRunner();
  if (r.workerTabId === tabId) await setRunner({ workerTabId: null, workerWindowId: null });
});
chrome.runtime.onStartup.addListener(() => {
  pump();
});
chrome.downloads.setUiOptions({ enabled: true }).catch(() => {
});
chrome.runtime.onInstalled.addListener(() => {
  scheduleBadge();
});
pump();
scheduleBadge();
backfillChatUrls().catch(() => {
});
backfillInboxPreviews().catch(() => {
});
export {
  inboxPreview,
  inboxWaitMs,
  localFileNames,
  mdSafe,
  okAvatar,
  searchUrl,
  shouldSync
};
