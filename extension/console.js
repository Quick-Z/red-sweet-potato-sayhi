import { send, describe, esc, fmtTime, STATUS_TEXT, STATUS_TONE } from "./lib/status.js";
import { fsText, stripRaw } from "./lib/humanize.js";
import { openOptions } from "./lib/nav.js";
import { inWorkHours } from "./lib/rules.js";
const $ = (id) => document.getElementById(id);
const BLOCKED = ["login", "verify", "limit"];
const BLOCKED_TEXT = {
  verify: "小红书要你完成验证。请打开小红书窗口完成验证，再点上面的「我处理好了，继续」。插件不会自己处理验证码。",
  login: "小红书的登录失效了。请打开小红书窗口重新登录，再点上面的「我处理好了，继续」。",
  limit: "小红书提示操作太频繁。建议过几个小时或明天再继续，马上继续可能被限制得更严重。"
};
const LIMIT_CONFIRM = "小红书刚提示操作太频繁。确定现在就继续吗？建议过几个小时再点。";
const fsHere = (m) => fsText(m).replace(/(照|见)上面第/g, "$1设置页飞书说明里的第");
let st = null;
let filter = null;
let selected = null;
const selectedByTab = { cands: null, chats: null };
let tab = "cands";
let busy = false;
const LOG_TYPE = { local: "本地保存", search: "搜索", prescreen: "标题初筛", note: "看帖子", profile: "看主页", screen: "AI 判断", ai: "AI", feishu: "飞书", pause: "暂停", control: "操作", manual: "人工", example: "样例", page: "页面", like: "点赞", comment: "评论", notice: "看通知", warm: "私信判断", greet: "打招呼", inbox: "私信列表", chat: "看私信", reply: "回复" };
const RESULT_TEXT = {
  ok: "成功",
  skip: "跳过",
  notify_fail: "通知失败",
  opener_reject: "开场白没过检查",
  reply_reject: "回复没过检查",
  rescreen: "重新判断",
  human_replied: "发现你自己回复了",
  error: "出错",
  failed: "失败",
  empty: "没搜到",
  gone: "看不到了",
  parse_error: "AI 的回答看不懂",
  sort_failed: "没能按最新排序",
  no_data: "没读到页面数据",
  fallback: "换了个办法",
  already: "之前就赞过",
  uncertain: "没确认到",
  stopped: "今天先不做了",
  rejected: "没过检查",
  comment_reject: "评论没过检查"
};
const PROBLEM_RE = /error|fail|pause|verify|login|limit|needs_human|reject|uncertain|no_data/;
const isProblem = (a) => a.type === "pause" || PROBLEM_RE.test(String(a.result || "")) && a.result !== "screened_reject";
const FILTERS = [
  { id: "all", label: "全部" },
  { id: "waiting", label: "等你处理", waiting: true, hot: true },
  { id: "new", label: "未读消息", newMessage: true, cls: "new", title: "插件还没核对的新消息，包括已经点过「不再提醒」的；插件照样会去看和回复" },
  { id: "interested", label: "有意向", statuses: ["interested"] },
  { id: "chatting", label: "聊天中", statuses: ["chatting"] },
  { id: "greeted", label: "已打招呼", statuses: ["greeted", "no_reply"] },
  { id: "took_over", label: "人工已接手", statuses: ["human_took_over"] },
  { id: "qualified", label: "合适待打招呼", statuses: ["qualified", "greet_pending_review"] },
  { id: "maybe", label: "待定", statuses: ["maybe"] },
  { id: "found", label: "待筛选", statuses: ["found"] },
  { id: "reject", label: "不合适", statuses: ["screened_reject", "unavailable", "not_interested", "do_not_contact"] }
];
const needsYou = (c) => ["needs_human", "interested"].includes(c.status) && !c.handledAt;
const canTakeOver = (c, contacted) => !!contacted || c.status === "needs_human";
function replyPlan(c) {
  if (!autoGreet() || c.status !== "chatting" || !c.replyDueAt) return "";
  const r = st && st.runner || {};
  const hm = (ts) => {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const when = c.replyDueAt > Date.now() ? `AI 计划 ${hm(c.replyDueAt)} 左右回复他（按设置随机等几分钟再回，像真人一样不秒回）。` : "AI 回复他的时间到了，轮到这一步就会回。";
  const why = !r.running ? "不过插件现在没在运行，点「开始」后才会回。" : r.paused ? "不过插件现在暂停着，点「继续」后才会回。" : r.phase === "yield" ? "不过你正在看插件自己的小红书标签页，切到别的标签页后它才会回。" : r.phase === "offhours" ? "不过现在不是工作时间，上班后才会回。" : r.phase === "rest" ? "插件正在休息（防止被小红书限制），休息完会回。" : "";
  return `<div>${esc(when + why)}</div>`;
}
const aiChatting = (c) => ["greeted", "no_reply", "chatting"].includes(c.status);
const tookOver = (c) => c.status === "human_took_over" || ["needs_human", "interested"].includes(c.status) && !!c.handledAt;
const posEnabled = (c) => !st || !Array.isArray(st.positions) || st.positions.some((p) => p.id === c.positionId && p.enabled);
const newMsgOf = (c) => c.needsCheck && c.inboxPreview && !c.inboxPreview.mine && aiChatting(c) && posEnabled(c) ? c.inboxPreview : null;
const clipText = (s, n) => {
  const chars = Array.from(String(s ?? "").replace(/\s+/g, " ").trim());
  return chars.length > n ? `${chars.slice(0, n).join("")}…` : chars.join("");
};
function newMsgNext(s) {
  const r = s.runner || {};
  if (!(s.mode === "auto" && s.aiOn)) return "插件会把消息记下来，不会自动回复";
  if (s.configProblem) return "设置还没填好，填好以后插件才会去看并回复";
  if (!r.running) return "插件没在运行，点「开始」后会去看并回复";
  if (r.paused) return "插件暂停中，点「继续」后会去看并回复";
  const wh = s.workHours;
  if (r.phase === "offhours" || wh && wh.start && wh.end && !inWorkHours(new Date(), wh)) return "现在是下班时间，到了工作时间插件会去看并回复";
  if (r.phase === "rest") return "插件休息完就会去看";
  if (r.phase === "yield") return "你切到别的标签页后插件会去看";
  return "插件马上会去看";
}
const newMsgKey = (s) => JSON.stringify(s && s.newMessages || []);
const AUTO_TOOK_RE = /自己回复了/;
const FOCUS_TIP = "这是插件自己用的小红书页面，只用来看它在干什么、处理验证码。别在里面聊天，插件随时会用它。";
const FOCUS_TIP_NEW = "插件自己的小红书页面现在没开着。点了会新开一个普通的小红书页面，方便你登录或完成验证。";
const statusTag = (s) => `<span class="tag ${STATUS_TONE[s] || ""}">${esc(STATUS_TEXT[s] || s)}</span>`;
function setHtml(el, html) {
  if (el._html === html) return;
  el._html = html;
  el.innerHTML = html;
}
let errTimer;
function showErr(msg, isErr = true) {
  clearTimeout(errTimer);
  $("mainErr").textContent = msg || "";
  $("mainErr").classList.toggle("err", isErr);
  $("mainErr").hidden = !msg;
  if (msg && !isErr) errTimer = setTimeout(() => showErr(""), 6e3);
}
const safeUrl = (u) => /^https:\/\//i.test(String(u || "")) ? String(u) : "";
let statusFails = 0;
let statusSeq = 0;
let shownSeq = 0;
async function refreshStatus() {
  const seq = ++statusSeq;
  let s;
  try {
    s = await send({ type: "status" });
  } catch (e) {
    if (seq > shownSeq && ++statusFails >= 3) {
      $("dot").className = "dot danger";
      $("stateTitle").textContent = "连不上插件";
      $("stateDetail").textContent = "插件可能刚更新过或被关掉了，刷新一下这个页面试试";
      $("stateSep").hidden = false;
    }
    return null;
  }
  if (seq <= shownSeq) return s;
  shownSeq = seq;
  statusFails = 0;
  const prev = st;
  st = s;
  renderStatus();
  renderChips();
  renderToolbar();
  renderSyncBars();
  if (tab === "log") renderToday();
  const withDetail = tab === "cands" || tab === "chats";
  let detailDone = false;
  if (!prev || prev.configProblem !== st.configProblem || prev.mode !== st.mode || prev.aiOn !== st.aiOn || !!(prev.goal && prev.goal.reached) !== !!(st.goal && st.goal.reached)) {
    renderList();
    if (selected && prev && withDetail) {
      showDetail(selected, true);
      detailDone = true;
    }
  } else if (newMsgKey(prev) !== newMsgKey(st)) {
    if (tab === "chats") refreshChats();
    else refreshList();
    if (selected && withDetail) {
      showDetail(selected, true);
      detailDone = true;
    }
  } else if (selected && withDetail && newMsgNext(prev) !== newMsgNext(st)) {
    showDetail(selected, true);
    detailDone = true;
  }
  const finished = (mod) => !!(prev && prev.modules && st.modules && prev.modules[mod] && prev.modules[mod].state !== "idle" && (st.modules[mod] || {}).state === "idle");
  if (finished("chat") && tab === "chats") {
    refreshChats();
    if (selected && !detailDone) {
      showDetail(selected, true);
      detailDone = true;
    }
  }
  if (finished("like") && tab === "likes") refreshEngage("likes");
  if (finished("comment") && tab === "comments") refreshEngage("comments");
  if (selected && withDetail && !detailDone && detailPending) showDetail(selected, true);
  return s;
}
const dropOlderStatus = () => {
  shownSeq = statusSeq;
};
const needsSetup = (s) => !!s.configProblem && (!s.runner.running || s.runner.paused && s.runner.pauseKind === "config");
function mainOf(s) {
  const r = s.runner;
  if (needsSetup(s)) return { text: "去设置", act: "setup", primary: true };
  if (!r.running) return { text: "开始", act: "start", primary: true };
  if (!r.paused) return { text: "暂停", act: "pause", primary: false };
  if (r.pauseKind === "limit") return { text: "我知道了，继续", act: "start", confirm: LIMIT_CONFIRM, primary: true };
  if (BLOCKED.includes(r.pauseKind)) return { text: "我处理好了，继续", act: "start", primary: true };
  return { text: "继续", act: "start", primary: true };
}
function renderStatus() {
  const r = st.runner;
  const d = describe(st);
  let { title, detail } = d;
  if (r.paused && BLOCKED.includes(r.pauseKind)) {
    const why = String(r.pauseReason || "").trim();
    detail = why && !/[。！？.!?]$/.test(why) ? `${why}。` : why;
  } else if (r.paused && r.pauseKind === "ai") {
    detail = "";
  } else if (r.paused && r.pauseKind === "config") {
    if (st.configProblem) detail = st.configProblem;
    else {
      title = "已暂停";
      detail = "设置已经填好了，点「继续」接着干";
    }
  }
  if (!r.paused && r.phase === "idle" && st.goal && st.goal.reached && /达到目标/.test(detail)) {
    detail = st.goal.engage ? "不再打招呼，刷帖、点赞、评论照常" : "现在只回复已经在聊的人";
  }
  const dotTone = d.tone === "run" && st.waiting > 0 ? "warn" : d.tone;
  $("dot").className = `dot ${dotTone}`;
  $("stateTitle").textContent = title;
  $("stateDetail").textContent = detail;
  $("stateSep").hidden = !detail;
  const me = r.me && r.me.nickname;
  $("me").hidden = !me;
  $("me").textContent = me ? `账号：${me}` : "";
  const main = $("main");
  const m = mainOf(st);
  if (main.textContent !== m.text) main.textContent = m.text;
  main.classList.toggle("primary", m.primary);
  main.title = m.act === "setup" ? st.configProblem : "";
  if (!busy) main.disabled = false;
  const noTab = r.workerTabId == null;
  $("focus").disabled = false;
  $("focus").title = noTab ? FOCUS_TIP_NEW : FOCUS_TIP;
  $("stop").hidden = !r.running;
  setHtml($("summary"), summaryHtml());
  const tip = [title + (detail ? `：${detail}` : ""), $("summary").textContent.replace(/\s*改设置 →\s*$/, "")].filter(Boolean).join("\n");
  if ($("stateBox").title !== tip) $("stateBox").title = tip;
  setHtml($("pills"), pillsHtml());
  const banners = bannersHtml();
  setHtml($("banners"), banners);
  $("banners").hidden = !banners;
  const c = st.counters || {};
  setHtml($("tGreet"), `${c.greet || 0}<small>/${esc(st.limits.greetPerDay)}</small>`);
  $("tReplied").textContent = c.replied || 0;
  $("tFound").textContent = c.found || 0;
  $("tQualified").textContent = c.qualified || 0;
}
function summaryHtml() {
  const wh = st.workHours || {};
  const auto = st.aiOn && st.mode === "auto";
  const g = st.goal || {};
  const sw = st.switches || { greet: auto, like: true, comment: true };
  const on = [sw.greet && "私信", sw.like && "点赞", sw.comment && "评论"].filter(Boolean);
  const parts = [!st.aiOn ? "只收集名单（还没填 AI 密钥）" : on.length ? `开着：${on.join("、")}${sw.greet ? "" : "（不发私信）"}` : "只找人（私信、点赞、评论都关着）"];
  if (wh.start && wh.end) parts.push(wh.start === wh.end ? "24 小时工作" : `每天 ${esc(wh.start)}–${esc(wh.end)} 私信、点赞、评论，找人 24 小时`);
  if (auto) parts.push(`每天最多打招呼 ${esc(st.limits.greetPerDay)} 人`);
  if (Number(g.target) > 0 && !g.reached) parts.push(`有意向 ${esc(g.interested || 0)}/${esc(g.target)} 人（到数后不再打招呼）`);
  return `${parts.join(" · ")}　<a href="options.html" data-go="">改设置 →</a>`;
}
function pillsHtml() {
  const out = [];
  if (st.waiting > 0) {
    out.push(`<button class="stat-pill danger" data-act="waiting" title="有意向、需要你看一下的人。点了只看这些人"><span class="sdot"></span>等你处理<b>${esc(st.waiting)}</b></button>`);
  }
  const fresh = (st.newMessages || []).filter((m) => (m.at || 0) > dismissNewAt);
  if (fresh.length) {
    const tip = fresh.slice(0, 5).map((m) => `${m.nickname || "（没有昵称）"}：${clipText(m.text, 60)}`).join("\n") + (fresh.length > 5 ? `
……还有 ${fresh.length - 5} 个人` : "") + `
${newMsgNext(st)}`;
    out.push(`<button class="stat-pill info" data-act="new" title="${esc(tip)}"><span class="sdot"></span>新消息<b>${esc(fresh.length)}</b></button>`);
  }
  return out.join("");
}
let dismissNewAt = 0;
chrome.storage.local.get("uiDismiss").then(({ uiDismiss }) => {
  dismissNewAt = uiDismiss && uiDismiss.newMsgAt || 0;
}).catch(() => {
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.uiDismiss) dismissNewAt = changes.uiDismiss.newValue && changes.uiDismiss.newValue.newMsgAt || 0;
});
function bannersHtml() {
  const r = st.runner;
  const out = [];
  const banner = (tone, txt, btn, { act = "", go = null, whole = false, title = "", clear = null } = {}) => {
    const target = act ? `data-act="${act}"` : go != null ? `data-go="${esc(go)}"` : "";
    return `<div class="banner ${tone}${whole ? " action" : ""}"${whole ? ` ${target}` : ""}${title ? ` title="${esc(title)}"` : ""}><div class="txt">${txt}</div>` + (clear ? `<button class="ghost" data-act="${clear.act}" title="${esc(clear.title || "")}">${clear.text}</button>` : "") + (btn ? `<button ${target}>${btn}</button>` : "") + "</div>";
  };
  const at = (ts) => ts ? `（${fmtTime(ts)}）` : "";
  if (r.paused && BLOCKED.includes(r.pauseKind)) {
    out.push(banner("danger", BLOCKED_TEXT[r.pauseKind], "打开小红书窗口", { act: "focus" }));
  }
  if (r.paused && r.pauseKind === "ai") {
    const why = stripRaw(r.pauseReason) || "请到设置页「AI 帮手」里检查";
    out.push(banner("danger", `AI 用不了了：${esc(why)}`, "去设置", { go: "ai" }));
  }
  if (r.paused && r.pauseKind === "error") {
    out.push(banner(
      "danger",
      "插件出错停下了。点上面的「继续」可以再试一次；反复出错，就看看运行记录里出了什么问题，发给技术人员。",
      "看运行记录",
      { act: "problems" }
    ));
  }
  const l = st.local || {};
  if (l.enabled && l.lastError) {
    out.push(banner(
      "warn",
      `名单没能存到电脑${at(l.lastErrorAt)}：${esc(l.lastError)}`,
      "看看",
      { go: "save", title: l.lastError }
    ));
  }
  const s = st.sync || {};
  const syncErr = st.feishuReady ? s.lastError : "";
  const notifyErr = s.lastNotifyError || "";
  if (syncErr || notifyErr) {
    const syncWhy = syncErr ? fsHere(syncErr) : "";
    const notifyWhy = notifyErr ? fsHere(notifyErr) : "";
    const lines = syncWhy && syncWhy === notifyWhy ? [`飞书同步出错，通知也没发出去：${esc(syncWhy)}`] : [
      syncWhy && `飞书同步出错${at(s.lastErrorAt)}：${esc(syncWhy)}`,
      notifyWhy && `飞书通知没发出去${at(s.lastNotifyErrorAt)}：${esc(notifyWhy)}`
    ].filter(Boolean);
    const raw = [syncErr && `同步：${syncErr}`, notifyErr && `通知：${notifyErr}`].filter(Boolean).join("\n");
    out.push(banner("warn", lines.map((x) => `<div>${x}</div>`).join(""), "看看", { go: "save", title: raw }));
  }
  if (st.configProblem) {
    if (r.paused && r.pauseKind === "config") {
      out.push(banner("warn", "设置还不完整。点上面的「去设置」改好以后，回到这里点「继续」。"));
    } else {
      out.push(banner("warn", `设置还不完整：${esc(st.configProblem)}${r.running ? "" : "。点上面的「去设置」改好以后，再回来开始。"}`, "去设置", { go: "" }));
    }
  } else if (!st.aiOn) {
    out.push(banner("warn", "还没填 AI 密钥：现在只会收集名单，不会筛选和打招呼", "去填", { go: "ai" }));
  }
  const g = st.goal || {};
  if (g.reached) {
    out.push(banner(
      "ok",
      `已经有 <b>${esc(g.interested)}</b> 人有意向，达到目标了：${g.engage ? "不再打招呼；刷帖、点赞、评论照常，已经在聊的会接着回复" : "不再找新的人、不再打招呼，已经在聊的会接着回复"}`,
      "改目标",
      { go: "need" }
    ));
  }
  return out.join("");
}
function onBannerClick(e) {
  const el = e.target.closest("[data-act]");
  if (!el || el.disabled) return;
  if (el.tagName === "A") e.preventDefault();
  const act = el.dataset.act;
  if (act === "dismissWaiting") {
    const n = st && st.waiting || 0;
    if (!confirm(`把这 ${n} 个人标为已处理？

他们会从「等你处理」里拿掉，插件图标上的红色数字也会清掉。插件本来就不会再给他们发消息；以后在「有意向」「人工已接手」里还能找到他们。`)) return;
    el.disabled = true;
    send({ type: "dismissWaiting" }).then(() => {
      refreshStatus();
      refreshList();
    }).catch((err) => showErr(err.message)).finally(() => {
      el.disabled = false;
    });
    return;
  }
  if (act === "dismissNew") {
    const latest = Math.max(0, ...(st && st.newMessages || []).map((m) => m.at || 0));
    dismissNewAt = latest;
    chrome.storage.local.set({ uiDismiss: { newMsgAt: latest } }).catch(() => {
    });
    refreshStatus();
    return;
  }
  if (act === "focus") focusWorker();
  else if (act === "waiting") {
    switchTab("cands");
    selectFilter("waiting");
  } else if (act === "new") {
    switchTab("cands");
    selectFilter("new");
  } else if (act === "problems") {
    $("onlyProblems").checked = true;
    switchTab("log");
  }
}
$("banners").addEventListener("click", onBannerClick);
$("pills").addEventListener("click", onBannerClick);
$("listActs").addEventListener("click", onBannerClick);
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-go]");
  if (!el || el.disabled) return;
  e.preventDefault();
  if (el.closest("#localErr")) $("localErr").hidden = true;
  openOptions(el.dataset.go).catch((err) => {
    showErr(err.message);
    if (!el.dataset.go) location.href = chrome.runtime.getURL("options.html");
  });
});
async function focusWorker() {
  showErr("");
  try {
    await send({ type: "focusWorker" });
  } catch (e) {
    showErr(e.message);
  }
}
$("main").addEventListener("click", async (e) => {
  if (e.detail > 1) return;
  if (!st || busy) return;
  const shown = $("main").textContent;
  busy = true;
  $("main").disabled = true;
  showErr("");
  try {
    const fresh = await refreshStatus();
    if (!fresh) throw new Error("连不上插件，过几秒再试");
    const m = mainOf(fresh);
    if (m.text !== shown) {
      showErr("插件的状态刚刚变了，按钮已经跟着变了，看一下再点", false);
    } else if (m.act === "setup") {
      await openOptions();
    } else if (!m.confirm || confirm(m.confirm)) {
      await send({ type: m.act });
      dropOlderStatus();
    }
  } catch (err) {
    showErr(err.message);
  }
  busy = false;
  await refreshStatus();
  $("main").disabled = false;
});
$("focus").addEventListener("click", focusWorker);
$("stop").addEventListener("click", async () => {
  if (!confirm("彻底停止后要重新点「开始」才会继续。确定要停止吗？一般用「暂停」就行。")) return;
  showErr("");
  try {
    await send({ type: "stop" });
    dropOlderStatus();
  } catch (e) {
    showErr(e.message);
  }
  refreshStatus();
});
function chipCount(f) {
  if (f.waiting) return st.waiting || 0;
  if (f.newMessage) return (st.newMessages || []).length;
  const counts = st.counts || {};
  if (!f.statuses) return Object.values(counts).reduce((a, n) => a + (n || 0), 0);
  return f.statuses.reduce((a, s) => a + (counts[s] || 0), 0);
}
const autoGreet = () => !!(st && st.mode === "auto" && st.aiOn);
function renderChips() {
  if (!st || !filter) return;
  const html = FILTERS.map((f) => {
    const n = chipCount(f);
    if (f.id !== "all" && !n && f.id !== filter) return "";
    const label = f.id === "qualified" && !autoGreet() ? "合适" : f.label;
    const tip = f.title ? ` title="${esc(f.title)}"` : "";
    return `<button class="chip${f.hot ? " hot" : ""}${f.cls ? ` ${f.cls}` : ""}${f.id === filter ? " on" : ""}" data-f="${f.id}"${tip}>${esc(label)}<span class="c">${n}</span></button>`;
  }).join("");
  setHtml($("chips"), html);
}
function selectFilter(id) {
  if (!FILTERS.some((f) => f.id === id)) id = "all";
  filter = id;
  history.replaceState(null, "", id === "waiting" || id === "new" ? `#${id}` : location.pathname);
  renderChips();
  refreshList();
}
$("chips").addEventListener("click", (e) => {
  const b = e.target.closest("[data-f]");
  if (b) selectFilter(b.dataset.f);
});
function renderToolbar() {
  const l = st.local || {};
  const showLocal = !!(l.enabled && l.path);
  $("saved").hidden = !showLocal;
  $("openLocal").hidden = !showLocal;
  if (showLocal) {
    $("saved").textContent = l.saving ? "正在保存到电脑…" : `已自动保存到电脑 ${fmtTime(l.lastSavedAt)}`;
    $("saved").title = `保存在：${l.path}`;
  }
  const url = safeUrl(st.feishuBaseUrl);
  $("baseLink").hidden = !url;
  if (url && $("baseLink").getAttribute("href") !== url) $("baseLink").href = url;
}
let localErrTimer;
$("openLocal").addEventListener("click", async () => {
  clearTimeout(localErrTimer);
  $("localErr").hidden = true;
  try {
    await send({ type: "openLocalFolder" });
  } catch (e) {
    $("localErr").title = e.message;
    $("localErr").hidden = false;
    localErrTimer = setTimeout(() => {
      $("localErr").hidden = true;
    }, 3e4);
  }
});
let listSeq = 0;
let lastList = null;
async function refreshList() {
  if (!filter) return;
  const f = FILTERS.find((x) => x.id === filter) || FILTERS[0];
  const q = $("q").value.trim();
  const seq = ++listSeq;
  let res;
  try {
    res = await send({ type: "listCandidates", statuses: f.statuses, waiting: f.waiting || void 0, newMessage: f.newMessage || void 0, q: q || void 0, limit: 500 });
  } catch (e) {
    if (seq === listSeq) {
      lastList = null;
      setHtml($("rows"), `<div class="wx-pad err">读取失败：${esc(e.message)}</div>`);
    }
    return;
  }
  if (seq !== listSeq) return;
  lastList = { items: res.items || [], total: res.total || 0, q, filter: f.id };
  renderList();
}
function clearDetail(text) {
  detailKey = "";
  shownId = "";
  detailPending = false;
  $("detail").innerHTML = `<div class="wx-empty">${esc(text || "点左边一个人，看他的情况和对话")}</div>`;
}
function renderList() {
  if (!lastList) return;
  const { items, total, q, filter: fid } = lastList;
  $("listCount").textContent = total > items.length ? `共 ${total} 人，只显示最近更新的 ${items.length} 人` : `共 ${total} 人`;
  const acts = fid === "waiting" && total ? '<button class="sub-act" data-act="dismissWaiting" title="把他们都标为已处理，不再提醒（插件本来就不会再给他们发消息）">全部标为已处理</button>' : fid === "new" && total ? '<button class="sub-act" data-act="dismissNew" title="不再显示「新消息」的提醒。插件照样会去看他们的消息并回复；有新的消息还会再提醒">不再提醒</button>' : "";
  setHtml($("listActs"), acts);
  const sorted = [...items].sort((a, b) => activityAt(b) - activityAt(a));
  let changed = false;
  if (tab === "cands") {
    const ids = new Set(sorted.map((c) => c.userId));
    if (!selected || !ids.has(selected)) {
      selected = sorted.length ? sorted[0].userId : null;
      selectedByTab.cands = selected;
      changed = true;
    }
  }
  setHtml($("rows"), sorted.map(rowHtml).join("") || `<div class="wx-pad muted">${emptyHtml(q, fid)}</div>`);
  if (tab === "cands" && changed) {
    if (selected) showDetail(selected);
    else clearDetail(q ? "没有符合条件的人。" : "还没有候选人。");
  }
}
function emptyHtml(q, fid) {
  if (q) return "没有符合条件的人";
  if (fid === "all") {
    if (st && st.configProblem) return '设置还没填好，填好以后插件才能去小红书找人。 <button class="small" data-go="">去设置</button>';
    return "还没有候选人。点上面的「开始」，插件会自己去小红书找人。";
  }
  if (fid === "waiting") return "现在没有等你处理的人";
  if (fid === "new") return "现在没有未读消息";
  return "没有符合条件的人";
}
const activityAt = (c) => Math.max(c.lastInboundAt || 0, c.lastOutboundAt || 0, c.statusAt || 0, c.greetedAt || 0, c.createdAt || 0);
function rowHtml(c) {
  const s = c.screen || {};
  const ip = c.profile && c.profile.ipLocation || "";
  const nm = newMsgOf(c);
  const ava = safeAvatar(c.avatar);
  const score = s.stage === "profile" && s.score != null ? `<span class="score" title="AI 打的分">${esc(s.score)} 分</span>` : "";
  const dot = nm && !ava ? '<span class="newdot" title="有新消息，插件还没看"></span>' : "";
  const why = needsYou(c) ? c.summary || c.handoffReason || "" : "";
  const preview = why ? `<span class="pv" title="等你处理：${esc(why)}">${esc(clipText(why, 22))}</span>` : `<span class="pv">${esc(ip)}</span>`;
  const tip = [nm ? `新消息：${nm.text}` : "", why ? `等你处理：${why}` : ""].filter(Boolean).join("\n");
  return `<div class="wx-item${ava ? "" : " noava"}${c.userId === selected ? " selected" : ""}" data-id="${esc(c.userId)}" role="option" tabindex="0" aria-selected="${c.userId === selected}"${tip ? ` title="${esc(tip)}"` : ""}>
    ${ava ? avaHtml(c.nickname, c.userId, { src: ava, dot: !!nm }) : ""}
    <div>
      <div class="l1">${dot}<span class="nm">${esc(c.nickname || "（没有昵称）")}</span><span class="tm" title="${esc(fmtTime(activityAt(c)))}">${esc(shortTime(activityAt(c)))}</span></div>
      <div class="l2">${preview}${statusTag(c.status)}${score}</div>
    </div>
  </div>`;
}
$("rows").addEventListener("click", (e) => {
  const it = e.target.closest(".wx-item[data-id]");
  if (!it) return;
  selected = it.dataset.id;
  selectedByTab.cands = selected;
  for (const x of $("rows").querySelectorAll(".wx-item[data-id]")) {
    const on = x.dataset.id === selected;
    x.classList.toggle("selected", on);
    x.setAttribute("aria-selected", String(on));
  }
  showDetail(selected);
});
$("rows").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const it = e.target.closest(".wx-item[data-id]");
  if (!it) return;
  e.preventDefault();
  it.click();
});
let qTimer;
$("q").addEventListener("input", () => {
  clearTimeout(qTimer);
  qTimer = setTimeout(refreshList, 250);
});
const xsec = (tok) => tok ? `?xsec_token=${encodeURIComponent(tok)}&xsec_source=pc_search` : "";
const profileLink = (c) => `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(c.userId)}${xsec(c.xsecToken)}`;
const noteLink = (id, tok) => `https://www.xiaohongshu.com/explore/${encodeURIComponent(id)}${xsec(tok)}`;
const chatLink = (c) => safeUrl(c.chatUrl) || `https://www.xiaohongshu.com/chat?openUid=${encodeURIComponent(c.userId)}`;
const FIT = { yes: "合适", no: "不合适", maybe: "待定" };
const SEND_STATE = { sending: "发送中", unknown: "发送结果不确定", failed: "发送失败" };
const CTYPE_TEXT = { image: "图片", note: "笔记", sticker: "表情", video: "视频", other: "其他消息" };
const KEEP = { yes: "留下", maybe: "看不准，先留下", no: "跳过" };
const goalReached = () => !!(st && st.goal && st.goal.reached);
const greetsNow = () => autoGreet() && !goalReached();
const commentFirst = () => !!(st && st.switches && st.switches.comment && st.limits && st.limits.commentPerDay > 0);
function notContactedHint(c, messages) {
  const retry = greetsNow() && /开场白没过/.test(c.handoffReason || "") && !(messages || []).some((m) => m.direction === "in");
  return "插件还没给他发出过消息。你想自己联系他，就点「我来接手」；" + (retry ? "想让 AI 重新写一句开场白，点下面「改一下」里的「标为合适」；" : "") + "不打算联系，点下面的「不再联系」。";
}
const TAKE_FIRST_HINT = "点了以后插件就不会在你聊的时候插话，红色提醒也会消失。请在手机或新开的标签页里聊，别用插件自己的小红书标签页。";
const takeBtn = (c, contacted) => `<button class="primary" data-act="takeOverGo" data-id="${esc(c.userId)}" data-url="${esc(chatLink(c))}">${contacted ? "我来接手，去回复" : "我来接手，去联系他"}</button>`;
let detailTab = { id: "", tab: "" };
let detailKey = "";
let detailSeq = 0;
let shownId = "";
let detailPending = false;
const DRAFT_BUSY = ["syncing", "writing", "sending"];
async function showDetail(userId, quiet = false) {
  if (shownId !== userId) quiet = false;
  const seq = ++detailSeq;
  let res;
  try {
    res = await send({ type: "getCandidate", userId });
  } catch (e) {
    if (seq !== detailSeq || quiet) return;
    detailKey = "";
    shownId = "";
    $("detail").innerHTML = `<div class="err">读取失败：${esc(e.message)}</div>`;
    return;
  }
  if (seq !== detailSeq || userId !== selected) return;
  const next = st && res && res.candidate && newMsgOf(res.candidate) ? newMsgNext(st) : "";
  const rr = st && st.runner || {};
  const key = JSON.stringify(res) + (st ? `|${st.mode}|${st.aiOn}|${goalReached()}|${next}|${rr.running}|${rr.paused}|${rr.phase}|${Math.floor(Date.now() / 6e4)}` : "");
  if (quiet && key === detailKey) return;
  const typing = document.activeElement && document.activeElement.matches && document.activeElement.matches("#detail textarea[data-draft]");
  if (quiet && typing) {
    wxUpdateMsgs(res);
    return;
  }
  detailKey = key;
  detailPending = !!(res.draft && DRAFT_BUSY.includes(res.draft.state) || res.chatSync && res.chatSync !== "idle");
  if (detailTab.id !== userId || !detailTab.tab) {
    const hasChat = res.messages && res.messages.length || newMsgOf(res.candidate);
    detailTab = { id: userId, tab: hasChat ? "chat" : "ai" };
  }
  const pane = $("detail");
  const open = new Set([...pane.querySelectorAll("details[data-k][open]")].map((d) => d.dataset.k));
  if (!quiet) {
    const noChat = !res.contacted && !(res.messages || []).length;
    if (noChat && !wxPanel) {
      wxPanel = "ai";
      wxPanelAuto = true;
    } else if (!noChat && wxPanelAuto) {
      wxPanel = "";
      wxPanelAuto = false;
    }
  }
  renderWx(res, quiet ? open : new Set(), quiet);
  shownId = userId;
}
let wxPanel = "";
let wxPanelAuto = false;
const ICON = {
  sync: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>',
  ai: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M11 3l1.9 5.1L18 10l-5.1 1.9L11 17l-1.9-5.1L4 10l5.1-1.9z"/><path d="M18.5 14.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/></svg>',
  info: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c.8-4 4.2-6 8-6s7.2 2 8 6"/></svg>',
  more: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};
const PANEL_TITLE = { ai: "AI 怎么看", info: "资料", more: "更多" };
const ICON_LABEL = { ai: "AI", info: "资料", more: "更多" };
function stickBottom(box, stick) {
  if (!box || !stick) return;
  box.scrollTop = box.scrollHeight;
  for (const img of box.querySelectorAll("img")) if (!img.complete) img.addEventListener("load", () => {
    box.scrollTop = box.scrollHeight;
  }, { once: true });
}
function renderWx(res, open, quiet) {
  const pane = $("detail");
  const box = pane.querySelector(".wx-msgs");
  const atBottom = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const prevTop = box ? box.scrollTop : 0;
  const info = pane.querySelector(".wx-info");
  const infoTop = info ? info.scrollTop : 0;
  pane.innerHTML = wxHtml(res, open);
  const nb = pane.querySelector(".wx-msgs");
  if (nb) {
    if (!quiet || atBottom) stickBottom(nb, true);
    else nb.scrollTop = prevTop;
  }
  const ni = pane.querySelector(".wx-info");
  if (ni && quiet) ni.scrollTop = infoTop;
}
function wxUpdateMsgs(res) {
  const box = $("detail").querySelector(".wx-msgs");
  if (!box) return;
  const html = wxMsgsHtml(res.candidate, res.messages || [], newMsgOf(res.candidate));
  if (box.dataset.h === html) return;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  box.innerHTML = html;
  box.dataset.h = html;
  stickBottom(box, atBottom);
}
function wxHtml(res, open) {
  const { candidate: cand, messages = [], contacted } = res;
  const c = { ...cand, _commentActive: !!res.commentActive };
  const id = esc(c.userId);
  const waiting = needsYou(c);
  const take = canTakeOver(c, contacted);
  const nm = newMsgOf(c);
  const sync = res.chatSync || "idle";
  const panelBtn = (k, tip, extra = "") => `<button class="icon-btn labeled${wxPanel === k ? " on" : ""}${extra}" data-act="wxPanel" data-panel="${k}" data-id="${id}" data-tip="${tip}" aria-label="${tip}">${ICON[k]}<span class="icon-lbl">${ICON_LABEL[k]}</span></button>`;
  const syncTitle = sync === "running" ? "正在同步他的对话…" : sync === "queued" ? "排队同步中…" : "同步对话";
  const head = `<div class="wx-head">
    <div class="wx-head-main">
      <h2>${esc(c.nickname || "（没有昵称）")}</h2>${statusTag(c.status)}${c.manualStatus ? '<span class="tag">人工改过</span>' : ""}
      <span class="acts">
        ${contacted ? `<button class="icon-btn labeled${sync !== "idle" ? " spin" : ""}" data-act="syncChat" data-id="${id}"${sync !== "idle" ? " disabled" : ""} data-tip="${syncTitle}" aria-label="同步对话">${ICON.sync}<span class="icon-lbl">同步</span></button>` : ""}
        ${panelBtn("ai", "AI 怎么看")}${panelBtn("info", "他的资料")}${panelBtn("more", "更多：改状态、接手、打开主页", " tip-right")}
      </span>
    </div>
    ${wxStripHtml(c, messages, contacted, { waiting, take, nm })}
  </div>`;
  const msgsHtml = wxMsgsHtml(c, messages, nm);
  const msgs = `<div class="wx-msgs" data-h="${esc(msgsHtml)}">${msgsHtml}</div>`;
  const compose = contacted && c.status !== "do_not_contact" ? `<div class="wx-compose">${composeHtml(c, res)}</div>` : `<div class="wx-compose"><div class="hint">${c.status === "do_not_contact" ? "已经设为「不再联系」，不能再给他发消息" : "还没给他发过消息"}</div></div>`;
  const info = wxPanel ? `<aside class="wx-info">${wxPanelHtml(c, res, open)}</aside>` : "";
  return `<div class="wx-chat">${head}${msgs}${compose}</div>${info}`;
}
function wxStripHtml(c, messages, contacted, { waiting, take, nm }) {
  if (waiting) {
    const why = c.handoffReason || (c.status === "interested" ? "对方有意向" : "需要你看一下");
    const ai = [c.summary && `AI 小结：${c.summary}`, c.nextStep && `建议下一步：${c.nextStep}`].filter(Boolean).join("　");
    return `<div class="wx-strip danger">
      <div class="txt" title="${esc(`${why}${ai ? `
${ai}` : ""}
可以直接在下面写回复（或者点「AI 帮我写」），点发送由插件发出；想在小红书里自己聊，点右边的按钮。`)}"><div><b>等你处理：</b>${esc(why)}</div>${ai ? `<div class="sum">${esc(ai)}</div>` : ""}</div>
      <div class="acts" title="${esc(TAKE_FIRST_HINT)}">${take ? takeBtn(c, contacted) : `<a class="btn" href="${esc(chatLink(c))}" target="_blank" rel="noopener">去小红书看看</a>`}</div>
    </div>`;
  }
  if (aiChatting(c) && (take || nm)) {
    const txt = autoGreet() ? "AI 正在跟他聊。" : "插件现在不会自动回复他。";
    const fresh = nm ? `<div><b>私信列表里看到他发来新消息：「${esc(nm.text)}」</b>，插件还没打开他的会话核对。${esc(st ? `${newMsgNext(st)}。` : "")}</div>` : "";
    return `<div class="wx-strip info">
      <div class="txt">${fresh}<div>${esc(txt)}</div>${replyPlan(c) ? `<div class="sum">${replyPlan(c).replace(/^<div>|<\/div>$/g, "")}</div>` : ""}</div>
      ${take ? `<div class="acts" title="${esc(TAKE_FIRST_HINT)}">${takeBtn(c, contacted)}</div>` : ""}
    </div>`;
  }
  if (tookOver(c)) {
    return `<div class="wx-strip ok">
      <div class="txt"><div>你在跟进这个人：插件不会自动给他发消息，也不会自己去看他的会话（点右上角的 ⟳ 才会读）。</div></div>
      <div class="acts"><a class="btn" href="${esc(chatLink(c))}" target="_blank" rel="noopener">去小红书回复</a></div>
    </div>`;
  }
  return "";
}
function wxMsgsHtml(c, messages, nm) {
  const sorted = [...messages || []].sort((a, b) => (a.at || 0) - (b.at || 0) || (a.id || 0) - (b.id || 0));
  if (!sorted.length && !nm) {
    return `<div class="wx-none">${tookOver(c) ? "插件这里没有记下和他的私信。点右上角的 ⟳ 可以把最新的读进来。" : "还没和他聊过。<br>AI 怎么判断他：点右上角的 ✦；他的资料：👤；改状态（标为合适、不合适……）：⋯"}</div>`;
  }
  const out = [];
  let lastAt = 0;
  for (const m of sorted) {
    if (m.at && (!lastAt || m.at - lastAt > 5 * 6e4)) out.push(`<div class="wx-time">${esc(fmtTime(m.at))}</div>`);
    if (m.at) lastAt = m.at;
    const dir = m.direction === "in" ? "in" : "out";
    const meta = [];
    if (dir === "out" && m.kind === "greet") meta.push("开场白");
    else if (dir === "out" && m.kind === "manual") meta.push("你发的");
    else if (dir === "out" && m.kind === "reply") meta.push("AI 回的");
    const state = SEND_STATE[m.sendState];
    if (state) meta.push(`<span class="${m.sendState === "sending" ? "" : "err"}"${m.failReason ? ` title="${esc(m.failReason)}"` : ""}>${state}</span>`);
    const imgs = (m.images || []).map(safeUrl).filter(Boolean);
    const body = imgs.length ? imgs.map((u) => `<a class="imglink" href="${esc(u)}" target="_blank" rel="noopener" title="点开看大图"><img class="chatimg" src="${esc(u)}" alt="图片" loading="lazy" referrerpolicy="no-referrer"></a>`).join("") : esc(m.text || (CTYPE_TEXT[m.ctype] ? `[${CTYPE_TEXT[m.ctype]}]` : ""));
    out.push(`<div class="wx-row ${dir}">${dir === "in" ? avaHtml(c.nickname, c.userId, { src: c.avatar }) : avaHtml("", "", { me: true })}<div class="wx-col"><div class="wx-bub">${body}</div>${meta.length ? `<div class="wx-meta">${meta.join(" · ")}</div>` : ""}</div></div>`);
  }
  if (nm) {
    out.push(`<div class="wx-row in pending">${avaHtml(c.nickname, c.userId, { src: c.avatar })}<div class="wx-col"><div class="wx-bub">${esc(nm.text)}</div><div class="wx-meta">${esc([nm.timeText, "私信列表里看到的，插件还没核对"].filter(Boolean).join(" · "))}</div></div></div>`);
  }
  if (tookOver(c)) out.push('<div class="wx-time">你接手以后插件不会自己去看他的会话；想看最新的，点右上角的 ⟳</div>');
  return out.join("");
}
function wxPanelHtml(c, res, open) {
  const contacted = res.contacted;
  const src = c.source || null;
  const head = `<div class="wx-info-head"><b>${PANEL_TITLE[wxPanel] || ""}</b><button class="icon-btn tip-right" data-act="wxPanel" data-panel="${wxPanel}" data-id="${esc(c.userId)}" data-tip="收起" aria-label="收起">${ICON.close}</button></div>`;
  let body = "";
  if (wxPanel === "ai") body = aiHtml(c);
  else if (wxPanel === "info") body = infoHtml(c, open);
  else if (wxPanel === "more") {
    const links = [extLink(profileLink(c), "打开他的小红书主页")];
    if (src && src.noteId) links.push(extLink(noteLink(src.noteId, src.noteToken), "打开找到他的那篇帖子"));
    if (contacted) links.push(extLink(chatLink(c), "在小红书里打开私信（只看看，不接手）"));
    const take = canTakeOver(c, contacted);
    const waiting = needsYou(c);
    const topTake = take && (waiting || aiChatting(c));
    body = `<div class="linklist">${links.join("")}</div><div class="dfoot">${footHtml(c, contacted, topTake)}</div>`;
  }
  return head + `<div class="wx-info-body">${body}</div>`;
}
const plainList = (arr) => arr && arr.length ? `<ul class="plain">${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : '<div class="muted">无</div>';
const val = (x) => x == null || x === "" ? '<span class="muted">–</span>' : esc(x);
const extLink = (href, text, attrs = "") => `<a href="${esc(href)}" target="_blank" rel="noopener"${attrs}>${text}</a>`;
function footHtml(c, contacted, topTake) {
  const id = esc(c.userId);
  const foot = ["<h3>改一下</h3>"];
  if (!contacted) {
    const btn = (status, text) => `<button class="small" data-act="set" data-status="${status}" data-id="${id}"${c.status === status ? " disabled" : ""}>${text}</button>`;
    foot.push(`<div class="actions">
      <div class="row">${btn("qualified", "标为合适")}${btn("maybe", "待定")}${btn("screened_reject", "不合适")}${btn("do_not_contact", "不再联系")}
        ${st && st.aiOn ? `<button class="small" data-act="rescreen" data-id="${id}">让 AI 重新判断</button>` : ""}</div>
      ${greetsNow() ? `<div class="hint">${commentFirst() ? "标为合适后：能评论的会先在他帖子下评论，等他互动或满 1 天、AI 判断合适再打招呼；不能评论的直接打招呼" : "标为合适后会自动给他打招呼"}</div>` : autoGreet() ? '<div class="hint">已经达到目标人数，现在标为合适也不会去打招呼</div>' : '<div class="hint">私信开关关着：标为合适只会记录，不会自动打招呼</div>'}
    </div>`);
  } else if (c.status === "do_not_contact") {
    foot.push('<div class="muted">已经设为不再联系，AI 不会再回他</div>');
  } else {
    const hint = topTake ? "已经给他发过消息，不能再改回「合适」「待定」。想自己聊，点上面的「我来接手」" : "已经给他发过消息，不能再改回「合适」「待定」";
    foot.push(`<div class="actions"><div class="row"><button class="small" data-act="set" data-status="do_not_contact" data-id="${id}" data-confirm="1">不再联系（AI 不再回他）</button></div><div class="hint">${hint}</div></div>`);
  }
  return foot.join("");
}
const DRAFT_EDITS = new Map();
const SEND_ERR = new Map();
const draftKey = (uid, d) => `${uid}|${d && d.at || 0}`;
function lastIsOurs(messages) {
  const list = (messages || []).filter((m) => !(m.direction === "out" && m.sendState === "failed")).sort((a, b) => (a.at || 0) - (b.at || 0) || (a.id || 0) - (b.id || 0));
  const last = list[list.length - 1];
  return !!last && last.direction === "out";
}
const afterSendText = (c) => c.status === "interested" ? "他是「有意向」的人：你发出去以后 AI 也不会自动回他，后面还是你来跟进。" : "发出去以后，他再回消息由 AI 接着自动聊。";
function composeHtml(c, res, { sync: withSync = false } = {}) {
  const id = esc(c.userId);
  const d = res.draft && res.draft.state ? res.draft : null;
  const aiOk = !!(st && st.aiOn);
  const can = res.canSend || { ok: true };
  const quota = res.replyQuota;
  const btn = (act, label, { primary = false, disabled = false, title = "" } = {}) => `<button class="small${primary ? " primary" : ""}" data-act="${act}" data-id="${id}"${disabled ? " disabled" : ""}${title ? ` title="${esc(title)}"` : ""}>${label}</button>`;
  const busy2 = !!d && ["syncing", "writing", "sending"].includes(d.state);
  const editing = !!d && ["ready", "stale", "send_failed"].includes(d.state);
  const aiBtn = btn("draft", editing ? "让 AI 重新写" : "AI 帮我写", {
    disabled: !aiOk || busy2,
    title: aiOk ? "插件先同步他的最新消息（包括图片），AI 再按聊天记录写一条；你看过、改过再点发送" : "还没填 AI 密钥"
  });
  const quotaTxt = quota ? `今天联系人私信 ${esc(quota.used ?? 0)} / ${esc(quota.limit ?? 0)}` : "";
  const sync = res.chatSync || "idle";
  const syncBtn = withSync ? btn("syncChat", sync === "running" ? "正在同步…" : sync === "queued" ? "排队同步中…" : "同步对话", {
    disabled: sync !== "idle",
    title: "马上打开他的会话，把最新的消息读进来（插件一次只做一件事，可能要等一会）"
  }) : "";
  const notes = [];
  let box = "";
  let send2 = "";
  if (busy2) {
    notes.push(`<div class="hint">${d.state === "syncing" ? "正在同步他的最新消息，同步完 AI 就开始写…（插件一次只做一件事，可能要等一会）" : d.state === "writing" ? "AI 正在写…" : "排队发送中…（插件一次只做一件事），发出去以后会出现在上面的对话里。"}</div>`);
    box = `<textarea rows="4" disabled placeholder="${d.state === "sending" ? "" : "AI 正在写…"}">${esc(d.state === "sending" ? d.text || "" : "")}</textarea>`;
    send2 = d.state === "sending" ? "" : btn("discardDraft", "不用了");
  } else if (d && d.state === "unknown") {
    notes.push(`<div class="err">刚才那条发送结果不确定${d.error ? `（${esc(d.error)}）` : ""}。按规则插件不会自动重发，请<a href="${esc(chatLink(c))}" target="_blank" rel="noopener">去小红书看一下</a>到底发出去没有，看完点「知道了」。</div>`);
    box = `<textarea rows="4" disabled>${esc(d.text || "")}</textarea>`;
    send2 = btn("discardDraft", "知道了");
  } else {
    const key = editing ? draftKey(c.userId, d) : `${c.userId}|free`;
    const text = DRAFT_EDITS.has(key) ? DRAFT_EDITS.get(key) : editing ? d.text || "" : "";
    if (d && d.state === "sent") notes.push(`<div class="sentline">已发出${d.sentAt ? `（${fmtTime(d.sentAt)}）` : ""}。${esc(afterSendText(c))} <a href="#" data-act="discardDraft" data-id="${id}">知道了</a></div>`);
    if (d && d.state === "failed") notes.push(`<div class="err">AI 没写出来${d.error ? `：${esc(d.error)}` : ""}。可以再点「AI 帮我写」，或者自己写。</div>`);
    if (d && d.state === "stale") notes.push(`<div class="err">${esc(d.error || "他又发了新消息，先看一下上面的对话，再决定发不发")}</div>`);
    if (d && d.state === "send_failed") notes.push(`<div class="err">没发出去${d.error ? `：${esc(d.error)}` : ""}。可以改一下再点发送。</div>`);
    if (editing && d.note) notes.push(`<div class="draft-note">AI 提醒：${esc(d.note)}</div>`);
    if (can.ok === false && can.why) notes.push(`<div class="err">${esc(can.why)}</div>`);
    else if (lastIsOurs(res.messages)) notes.push('<div class="hint warn">他还没回你上一条，再发一条容易被当成追着发。</div>');
    const err = SEND_ERR.get(key);
    if (err) notes.push(`<div class="err">${esc(err)}</div>`);
    box = `<textarea data-draft="${esc(key)}" rows="4"${can.ok === false ? " disabled" : ""} placeholder="${can.ok === false ? "" : "写要回复他的话，或者点上面的「AI 帮我写」。⌘/Ctrl + 回车 发送"}">${esc(text)}</textarea>`;
    send2 = `${editing ? btn("discardDraft", "不用了") : ""}${btn("sendDraft", "发送", { primary: true, disabled: can.ok === false })}`;
  }
  const hint = `<span class="hint">${esc(afterSendText(c))}</span>`;
  return `<div class="draftbox">
    <div class="wx-tools">${aiBtn}${syncBtn}<span class="wx-quota">${quotaTxt}</span></div>
    ${notes.length ? `<div class="wx-notes">${notes.join("")}</div>` : ""}
    ${box}
    <div class="wx-send">${hint}${send2}</div>
  </div>`;
}
function aiHtml(c) {
  const s = c.screen || {};
  const out = [];
  if (s.stage === "profile") {
    out.push(`<div class="verdict ${esc(s.fit)}"><b>${esc(FIT[s.fit] || s.fit || "")}</b>${s.score != null ? ` · <b>${esc(s.score)} 分</b>` : ""}</div>`);
    if (s.persona) out.push(`<div>${esc(s.persona)}</div>`);
    out.push(`<div><div class="lbl">理由</div>${plainList(s.reasons)}</div>`);
    out.push(`<div><div class="lbl">风险点</div>${plainList(s.risks)}</div>`);
    if (s.at) out.push(`<div class="hint">判断时间 ${fmtTime(s.at)}</div>`);
  } else if (s.stage === "title") {
    out.push(`<div>只看标题就跳过：${esc(s.reason || "")}</div>`);
  } else {
    const pre = c.prescreen;
    out.push(`<div class="muted">还没判断${pre ? `（看标题时：${KEEP[pre.keep] || "留下"}${pre.reason ? `，${esc(pre.reason)}` : ""}）` : ""}</div>`);
  }
  if (c.unavailableReason) out.push(`<div class="err">主页无法查看：${esc(c.unavailableReason)}</div>`);
  return out.join("");
}
function likeText(l) {
  const t = l.noteTitle ? `《${esc(clipText(l.noteTitle, 24))}》` : "他的帖子";
  const when = l.at ? `（${fmtTime(l.at)}）` : "";
  const why = l.reason ? `：${esc(l.reason)}` : "";
  switch (l.state) {
    case "liked":
      return `赞了${t}${when}`;
    case "already":
      return `${t}之前就赞过${when}`;
    case "unknown":
      return `<span class="err">点了${t}，但没确认到有没有赞上${when}。不会再点</span>`;
    case "gone":
      return `<span class="muted">${t}已经看不到了，没点${when}</span>`;
    case "skipped":
      return `<span class="muted">没点${why}${when}</span>`;
    default:
      return `<span class="muted">没点成${why}${when}</span>`;
  }
}
const COMMENT_STATE = {
  sent: "已发出",
  unknown: "发了，但没确认到有没有发出去（不会再发）",
  failed: "没发成",
  sending: "发的时候插件停了，不确定有没有发出去（不会再发）",
  looking: "看帖子的时候插件停了，没发",
  skipped: "没评论",
  already: "这篇下面已经有这个号的评论",
  gone: "帖子看不到了，没评论"
};
function commentText(m, active = false) {
  if (active && ["looking", "sending"].includes(m.state)) {
    const link0 = m.noteId ? `<a href="${esc(noteLink(m.noteId, m.noteToken))}" target="_blank" rel="noopener">《${esc(clipText(m.noteTitle || "帖子", 24))}》</a>` : "";
    return `${link0} <span class="muted">正在评论…</span>`;
  }
  const link = m.noteId ? `<a href="${esc(noteLink(m.noteId, m.noteToken))}" target="_blank" rel="noopener">《${esc(clipText(m.noteTitle || "帖子", 24))}》</a>` : "";
  const who = m.replyTo ? `回复 ${esc(clipText(m.replyTo.nickname, 12))}：` : "";
  const said = m.text ? `${who}「${esc(m.text)}」` : "";
  const st2 = COMMENT_STATE[m.state] || m.state || "";
  const bad = ["unknown", "failed", "sending"].includes(m.state);
  const why = m.reason && !m.text ? `：${esc(m.reason)}` : "";
  return [link, said, `<span class="${bad ? "err" : "muted"}">${esc(st2)}${why}${m.at ? `（${fmtTime(m.at)}）` : ""}</span>`].filter(Boolean).join(" ");
}
function infoHtml(c, open) {
  const s = c.screen || {};
  const p = c.profile || {};
  const n = c.sourceNote || {};
  const src = c.source || null;
  const det = (k, title, body) => `<details data-k="${k}"${open.has(k) ? " open" : ""}><summary>${title}</summary>${body}</details>`;
  const out = [];
  out.push(`<dl class="kv">
    <dt>小红书号</dt><dd>${val(p.redId)}</dd>
    <dt>IP 属地</dt><dd>${val(p.ipLocation)}</dd>
    <dt>简介</dt><dd>${val(p.desc)}</dd>
    <dt>标签</dt><dd>${val((p.tags || []).join("、"))}</dd>
    <dt>数据</dt><dd>${p.readAt ? `关注 ${esc(p.follows ?? "–")} · 粉丝 ${esc(p.fans ?? "–")} · 获赞与收藏 ${esc(p.interaction ?? "–")} · 帖子 ${esc(p.posted ?? "–")}` : '<span class="muted">还没看主页</span>'}</dd>
    <dt>来源</dt><dd>${src ? `关键词「${esc(src.keyword || "")}」：${esc(src.noteTitle || "（无标题）")}` : '<span class="muted">–</span>'}</dd>
    ${c.like ? `<dt>点赞</dt><dd>${likeText(c.like)}</dd>` : ""}
    ${c.comment ? `<dt>评论</dt><dd>${commentText(c.comment, !!c._commentActive)}</dd>` : ""}
    ${(c.interactions || []).length ? `<dt>互动</dt><dd>${c.interactions.slice(-5).map((i) => `${esc(i.kind)}${i.text ? `「${esc(clipText(i.text, 30))}」` : ""}${i.at ? `<span class="muted">（${fmtTime(i.at)}）</span>` : ""}`).join("<br>")}</dd>` : ""}
    ${c.warm ? `<dt>私信判断</dt><dd>${c.warm.dm ? "可以私信" : "先不私信"}${c.warm.reason ? `：${esc(c.warm.reason)}` : ""}<span class="muted">（${fmtTime(c.warm.at)}）</span></dd>` : ""}
  </dl>`);
  if (n.desc) out.push(`<div><div class="lbl">来源帖子正文</div><div class="pre">${esc(n.desc)}</div></div>`);
  else if (n.gone) out.push(`<div><div class="lbl">来源帖子正文</div><div class="muted">${esc(n.reason || "帖子已经看不到了")}</div></div>`);
  if (p.notes && p.notes.length) out.push(det("notes", `主页帖子（${p.notes.length}）`, plainList(p.notes.map((x) => x.title || "（无标题）"))));
  const fs = c.feishuRecordId ? c.feishuDirty ? "有更新待同步" : "已同步" : "未同步";
  out.push(det("tech", "技术信息", `<dl class="kv">
    <dt>userId</dt><dd>${esc(c.userId)}</dd>
    <dt>飞书</dt><dd>${fs}</dd>
    <dt>找到时间</dt><dd>${val(fmtTime(c.createdAt))}</dd>
    <dt>更新时间</dt><dd>${val(fmtTime(c.updatedAt))}</dd>
    ${s.model ? `<dt>AI 模型</dt><dd>${esc(s.model)}</dd>` : ""}
  </dl>`));
  return out.join("");
}
$("detail").addEventListener("click", (e) => {
  const t = e.target.closest("button[data-dtab]");
  if (!t) return;
  const pane = $("detail");
  const bar = t.closest(".dtabs");
  const k = t.dataset.dtab;
  detailTab = { id: bar.dataset.id, tab: k };
  for (const b of bar.querySelectorAll("button[data-dtab]")) {
    b.classList.toggle("on", b === t);
    b.setAttribute("aria-selected", String(b === t));
  }
  for (const p of pane.querySelectorAll("[data-pane]")) p.hidden = p.dataset.pane !== k;
  const barTop = bar.offsetTop - 12;
  if (pane.scrollTop > barTop) pane.scrollTop = barTop;
});
$("detail").addEventListener("input", (e) => {
  const ta = e.target.closest("textarea[data-draft]");
  if (ta) DRAFT_EDITS.set(ta.dataset.draft, ta.value);
});
$("detail").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || !e.target.matches("textarea[data-draft]")) return;
  const b = e.target.closest(".draftbox") && e.target.closest(".draftbox").querySelector('button[data-act="sendDraft"]');
  if (b && !b.disabled) {
    e.preventDefault();
    b.click();
  }
});
let taking = null;
$("detail").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-act], a[data-act]");
  if (!b || b.disabled) return;
  if (b.tagName === "A") e.preventDefault();
  const userId = b.dataset.id;
  const act = b.dataset.act;
  if (act === "wxPanel") {
    const k = b.dataset.panel;
    wxPanel = wxPanel === k ? "" : k;
    wxPanelAuto = false;
    detailKey = "";
    if (userId === selected) showDetail(userId, true);
    return;
  }
  if (act === "takeOverGo" && taking) return;
  if (b.dataset.confirm && !confirm("设为「不再联系」以后，AI 不会再回他，也改不回让 AI 接着聊。确定吗？")) return;
  if (act === "sendDraft") {
    const ta = b.closest(".draftbox") && b.closest(".draftbox").querySelector("textarea[data-draft]");
    const key = ta ? ta.dataset.draft : "";
    const text = ta ? ta.value.trim() : "";
    b.disabled = true;
    if (!text) SEND_ERR.set(key, "要发的内容是空的");
    else {
      try {
        await send({ type: "sendDraft", userId, text });
        SEND_ERR.delete(key);
        DRAFT_EDITS.delete(key);
      } catch (err) {
        SEND_ERR.set(key, err.message);
      }
    }
    detailKey = "";
    if (userId === selected) await showDetail(userId, true);
    b.disabled = false;
    refreshStatus();
    if (tab === "chats") refreshChats();
    return;
  }
  b.disabled = true;
  try {
    if (act === "set") await send({ type: "setCandidateStatus", userId, status: b.dataset.status });
    else if (act === "rescreen") await send({ type: "rescreen", userId });
    else if (act === "syncChat") await send({ type: "syncChat", userId });
    else if (act === "draft") {
      for (const k of [...DRAFT_EDITS.keys()]) if (k.startsWith(`${userId}|`)) DRAFT_EDITS.delete(k);
      await send({ type: "draftReply", userId });
    } else if (act === "discardDraft") await send({ type: "discardDraft", userId });
    else if (act === "takeOverGo") {
      taking = userId;
      await send({ type: "takeOver", userId });
      const url = safeUrl(b.dataset.url);
      if (url) await chrome.tabs.create({ url, active: true });
    }
  } catch (err) {
    showErr(err.message);
  }
  if (act === "takeOverGo") taking = null;
  b.disabled = false;
  if (userId === selected) showDetail(userId, true);
  if (tab === "chats") refreshChats();
  else refreshList();
  refreshStatus();
});
const FUNNEL = [
  ["search", "搜索", "次"],
  ["found", "新找到", "人"],
  ["titleRejected", "只看标题就跳过", ""],
  ["note", "看帖子", ""],
  ["profile", "看主页", ""],
  ["screened", "AI 判断", ""],
  ["qualified", "合适", ""],
  ["like", "点赞", ""],
  ["greet", "打招呼", ""],
  ["reply", "回复联系人", "条"]
];
const QUOTA = [
  ["greet", "greetPerDay", "陌生人私信（打招呼）"],
  ["reply", "replyPerDay", "联系人私信"],
  ["like", "likePerDay", "点赞"],
  ["comment", "commentPerDay", "评论"],
  ["profile", "profilePerDay", "看主页"],
  ["note", "notePerDay", "看帖子"],
  ["search", "searchPerDay", "搜索"]
];
function renderToday() {
  if (!st) return;
  const c = st.counters || {};
  setHtml($("funnel"), FUNNEL.map(([k, label, unit]) => `<span>${label} <b>${c[k] || 0}</b>${unit ? ` ${unit}` : ""}</span>`).join('<span class="arr">→</span>'));
  setHtml($("quota"), QUOTA.filter(([, lk]) => st.limits && st.limits[lk] != null).map(([k, lk, label]) => {
    const used = c[k] || 0;
    const max = Number(st.limits[lk]) || 0;
    if (max <= 0) {
      return `<span>${label}</span><div class="bar"><i style="width:0"></i></div><span class="num muted">未开启</span>`;
    }
    const full = used >= max;
    const pct = Math.min(100, Math.round(used / max * 100));
    return `<span>${label}</span><div class="bar${full ? " full" : ""}"><i style="width:${pct}%"></i></div><span class="num">${used}/${max}${full ? ' <span class="err">已用完，明天继续</span>' : ""}</span>`;
  }).join(""));
}
const WEEK = "日一二三四五六";
function dayLabel(day, i) {
  if (i === 0) return "今天";
  if (i === 1) return "昨天";
  const m = /^(\d+)-(\d+)-(\d+)$/.exec(day || "");
  if (!m) return esc(day);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${m[2]}-${m[3]} 周${WEEK[d.getDay()]}`;
}
let logItems = [];
let logSeq = 0;
async function refreshLog() {
  const seq = ++logSeq;
  const [log, counters] = await Promise.all([
    send({ type: "log", limit: 300 }).catch((e) => ({ error: e.message })),
    send({ type: "counters", days: 7 }).catch((e) => ({ error: e.message }))
  ]);
  if (seq !== logSeq) return;
  if (counters.error) setHtml($("days"), `<tr><td colspan="6" class="err">读取失败：${esc(counters.error)}</td></tr>`);
  else {
    setHtml($("days"), (counters.days || []).map((d, i) => {
      const replied = i === 0 && st ? String(st.counters && st.counters.replied || 0) : '<span title="历史数据没有记录这一项">–</span>';
      return `<tr><td class="nowrap">${dayLabel(d.day, i)}</td><td class="n">${d.found || 0}</td><td class="n">${d.qualified || 0}</td><td class="n">${d.greet || 0}</td><td class="n">${replied}</td><td class="n">${d.reply || 0}</td></tr>`;
    }).join(""));
  }
  if (log.error) {
    setHtml($("logRows"), `<tr><td colspan="5" class="err">读取失败：${esc(log.error)}</td></tr>`);
    return;
  }
  logItems = log.items || [];
  renderLog();
}
const ENGAGE_TYPE = { like: "点赞", comment: "评论", reply: "回复评论" };
function engageResult(x) {
  if (x.type === "like") {
    return {
      liked: ["赞上了", "ok"],
      already: ["之前就赞过", "muted"],
      unknown: ["没确认到（不会再点）", "danger"],
      failed: ["没点成", "danger"],
      gone: ["帖子看不到了", "muted"],
      skipped: ["没点", "muted"]
    }[x.state] || [x.state, "muted"];
  }
  if (x.active && ["looking", "sending"].includes(x.state)) return ["正在评论…", "muted"];
  return {
    sent: ["已发出", "ok"],
    unknown: ["没确认到（不会再发）", "danger"],
    failed: ["没发成", "danger"],
    sending: ["发的时候插件停了，不确定发没发出去", "danger"],
    looking: ["看帖子时插件停了，没发", "muted"],
    already: ["之前评论过", "muted"],
    gone: ["帖子看不到了", "muted"],
    skipped: ["没评论", "muted"]
  }[x.state] || [x.state, "muted"];
}
const engageBad = (x) => engageResult(x)[1] === "danger";
const ENGAGE_TABS = {
  likes: {
    chips: "likeChips",
    rows: "likeRows",
    summary: "likeSummary",
    skipped: "likeSkipped",
    cols: 5,
    keep: (x) => x.type === "like",
    resp: (x) => x.responses || [],
    filters: [["all", "全部"], ["resp", "有回应的"], ["bad", "没成功的"]],
    empty: "还没有点过赞"
  },
  comments: {
    chips: "commentChips",
    rows: "commentRows",
    summary: "commentSummary",
    skipped: "commentSkipped",
    cols: 6,
    keep: (x) => x.type !== "like",
    resp: (x) => x.interactions || [],
    filters: [["all", "全部"], ["resp", "有互动的"], ["bad", "没成功的"]],
    empty: "还没有评论过"
  }
};
const engageFilter = { likes: "all", comments: "all" };
const engageData = { likes: null, comments: null };
const engageSeq = { likes: 0, comments: 0 };
async function refreshEngage(which = tab) {
  const t = ENGAGE_TABS[which];
  if (!t) return;
  const seq = ++engageSeq[which];
  let res;
  try {
    res = await send({ type: "listEngagements", skipped: $(t.skipped).checked });
  } catch (e) {
    if (seq === engageSeq[which]) setHtml($(t.rows), `<tr><td colspan="${t.cols}" class="err">读取失败：${esc(e.message)}</td></tr>`);
    return;
  }
  if (seq !== engageSeq[which]) return;
  engageData[which] = res;
  renderEngage(which);
}
const postCell = (x) => x.noteId ? `<a href="${esc(noteLink(x.noteId, x.noteToken))}" target="_blank" rel="noopener">${esc(clipText(x.noteTitle || "（无标题）", 24))}</a>` : '<span class="muted">–</span>';
const whoCell = (x) => `<button class="who" data-uid="${esc(x.userId)}" title="在候选人里打开他">${esc(clipText(x.nickname || "（没有昵称）", 14))}</button>`;
const respList = (arr) => arr.slice(-3).map((i) => `${esc(i.kind)}${i.text ? `「${esc(clipText(i.text, 16))}」` : ""}${i.at ? `<span class="muted">（${fmtTime(i.at)}）</span>` : ""}`).join("<br>");
function likeRowHtml(x) {
  const [res, tone] = engageResult(x);
  const why = x.reason && tone !== "ok" ? `<div class="hint">${esc(x.reason)}</div>` : "";
  const resp = x.responses || [];
  const respHtml = resp.length ? respList(resp) + (resp.length > 3 ? `<div class="hint">一共 ${resp.length} 回</div>` : "") : '<span class="muted">–</span>';
  return `<tr><td class="muted nowrap">${fmtTime(x.at)}</td><td>${whoCell(x)}</td><td>${postCell(x)}</td><td><span class="tag ${tone}">${esc(res)}</span>${why}</td><td class="resp">${respHtml}</td></tr>`;
}
function commentRowHtml(x) {
  const [res, tone] = engageResult(x);
  const reply = x.replyTo ? `<span class="muted">回复 ${esc(clipText(x.replyTo.nickname, 12))}「${esc(clipText(x.replyTo.text, 30))}」：</span><br>` : "";
  const said = x.text ? `${reply}${esc(x.text)}` : '<span class="muted">–</span>';
  const why = x.reason && tone !== "ok" ? `<div class="hint">${esc(x.reason)}</div>` : "";
  const acts = (x.interactions || []).length ? `<div class="hint">对方互动 ${x.interactions.length} 回：${esc(x.interactions.slice(-3).map((i) => i.kind + (i.text ? `「${clipText(i.text, 16)}」` : "")).join("，"))}</div>` : "";
  const warm = x.warm ? `<div class="hint ${x.warm.dm ? "ok" : ""}">AI：${x.warm.dm ? "可以私信" : "先不私信"}${x.warm.reason ? `（${esc(x.warm.reason)}）` : ""}</div>` : "";
  return `<tr><td class="muted nowrap">${fmtTime(x.at)}</td><td class="nowrap">${ENGAGE_TYPE[x.type] || x.type}</td><td>${whoCell(x)}</td><td>${postCell(x)}</td><td class="said">${said}${why}${acts}${warm}</td><td><span class="tag ${tone}">${esc(res)}</span></td></tr>`;
}
function renderEngage(which) {
  const t = ENGAGE_TABS[which];
  if (!t) return;
  const items = (engageData[which] && engageData[which].items || []).filter(t.keep);
  const pass = { all: () => true, resp: (x) => t.resp(x).length > 0, bad: engageBad };
  if (!pass[engageFilter[which]]) engageFilter[which] = "all";
  setHtml($(t.chips), t.filters.map(([id, label]) => {
    const n = items.filter(pass[id]).length;
    return `<button class="chip${engageFilter[which] === id ? " on" : ""}${id === "bad" && n ? " hot" : ""}" data-ef="${id}">${label}<span class="c">${n}</span></button>`;
  }).join(""));
  const c = st && st.counters || {};
  const lim = st && st.limits || {};
  setHtml($(t.summary), which === "likes" ? `今天点赞 ${esc(c.like || 0)}/${esc(lim.likePerDay ?? "–")} 次。点赞对方看得到；「没确认到」的插件不会再点，可以点帖子去小红书核对。` : `今天评论 ${esc(c.comment || 0)}/${esc(lim.commentPerDay ?? "–")} 条。评论所有人都看得到；「没确认到」的插件不会再发，可以点帖子去小红书核对。`);
  const list = items.filter(pass[engageFilter[which]]);
  setHtml($(t.rows), list.map(which === "likes" ? likeRowHtml : commentRowHtml).join("") || `<tr><td colspan="${t.cols}" class="muted">${items.length ? "没有符合条件的记录" : t.empty}</td></tr>`);
}
for (const which of Object.keys(ENGAGE_TABS)) {
  const t = ENGAGE_TABS[which];
  $(t.chips).addEventListener("click", (e) => {
    const b = e.target.closest("[data-ef]");
    if (!b) return;
    engageFilter[which] = b.dataset.ef;
    renderEngage(which);
  });
  $(t.skipped).addEventListener("change", () => refreshEngage(which));
  $(t.rows).addEventListener("click", (e) => {
    const b = e.target.closest("button.who[data-uid]");
    if (!b) return;
    selectedByTab.cands = b.dataset.uid;
    switchTab("cands");
  });
}
let chatSeq = 0;
let chatList = null;
async function refreshChats() {
  const q = $("cq").value.trim();
  const seq = ++chatSeq;
  let res;
  try {
    res = await send({ type: "listChats", q: q || void 0, limit: 500 });
  } catch (e) {
    if (seq === chatSeq) {
      chatList = null;
      setHtml($("chatRows"), `<div class="wx-pad err">读取失败：${esc(e.message)}</div>`);
    }
    return;
  }
  if (seq !== chatSeq) return;
  chatList = { items: res.items || [], total: res.total || 0, q };
  renderChats();
}
const DRAFT_BADGE = {
  syncing: ["准备写回复", "idle"],
  writing: ["AI 在写", "idle"],
  ready: ["有草稿", "warn"],
  stale: ["草稿要再看看", "warn"],
  failed: ["没写出来", "danger"],
  sending: ["发送中", "run"],
  send_failed: ["没发出去", "danger"],
  unknown: ["发送不确定", "danger"]
};
const safeAvatar = (u) => /^https:\/\/[a-z0-9.-]+\.xhscdn\.com\//i.test(String(u || "")) ? String(u) : "";
const AVA_COLORS = ["#f59f00", "#37b24d", "#1c7ed6", "#ae3ec9", "#f76707", "#0ca678", "#4263eb", "#d6336c", "#74b816", "#1098ad"];
function avaHtml(name, id, { dot = false, me = false, src = "" } = {}) {
  if (me) return '<div class="wx-ava" style="background:var(--brand)">我</div>';
  const url = safeAvatar(src);
  if (url) return `<div class="wx-ava img"><img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">${dot ? '<span class="dot"></span>' : ""}</div>`;
  let h = 0;
  for (const ch of String(id || name || "")) h = h * 31 + ch.codePointAt(0) >>> 0;
  const first = Array.from(String(name || "").trim())[0] || "?";
  return `<div class="wx-ava" style="background:${AVA_COLORS[h % AVA_COLORS.length]}">${esc(first)}${dot ? '<span class="dot"></span>' : ""}</div>`;
}
function shortTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 864e5);
  if (diff === 0) return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  if (diff === 1) return "昨天";
  const md = `${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}-${md}`;
}
function chatRowHtml(x) {
  const nm = x.newMsg;
  const pv = nm ? `<span class="pv new" title="${esc(nm.text)}">[新消息] ${esc(nm.text)}</span>` : `<span class="pv" title="${esc(x.lastText || "")}">${esc((x.lastDir === "out" ? "我：" : "") + (x.lastText || "")) || "&nbsp;"}</span>`;
  const badge = DRAFT_BADGE[x.draftState];
  return `<div class="wx-item${x.userId === selected ? " selected" : ""}" data-id="${esc(x.userId)}" role="option" tabindex="0" aria-selected="${x.userId === selected}">
    ${avaHtml(x.nickname, x.userId, { dot: !!nm, src: x.avatar })}
    <div>
      <div class="l1"><span class="nm">${esc(x.nickname || "（没有昵称）")}</span><span class="tm">${esc(shortTime(x.lastAt))}</span></div>
      <div class="l2">${pv}${badge ? `<span class="tag ${badge[1]}">${badge[0]}</span>` : ""}${statusTag(x.status)}</div>
    </div>
  </div>`;
}
function renderChats() {
  if (!chatList) return;
  const { items, total, q } = chatList;
  $("chatCount").textContent = total > items.length ? `共 ${total} 人，只显示最近的 ${items.length} 人` : `共 ${total} 人`;
  let changed = false;
  if (tab === "chats") {
    const ids = new Set(items.map((x) => x.userId));
    if (!selected || !ids.has(selected)) {
      selected = items.length ? items[0].userId : null;
      selectedByTab.chats = selected;
      if (selected) detailTab = { id: selected, tab: "chat" };
      changed = true;
    }
  }
  setHtml($("chatRows"), items.map(chatRowHtml).join("") || `<div class="wx-pad muted">${q ? "没有符合条件的人" : "还没有私信过谁。插件给合适的人打过招呼以后，他们会出现在这里。"}</div>`);
  if (tab === "chats" && changed) {
    if (selected) showDetail(selected);
    else clearDetail(q ? "没有符合条件的人。" : "还没有私信过谁。");
  }
}
$("chatRows").addEventListener("click", (e) => {
  const it = e.target.closest(".wx-item[data-id]");
  if (!it) return;
  selected = it.dataset.id;
  selectedByTab.chats = selected;
  detailTab = { id: selected, tab: "chat" };
  for (const x of $("chatRows").querySelectorAll(".wx-item[data-id]")) {
    const on = x.dataset.id === selected;
    x.classList.toggle("selected", on);
    x.setAttribute("aria-selected", String(on));
  }
  showDetail(selected);
});
$("chatRows").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const it = e.target.closest(".wx-item[data-id]");
  if (!it) return;
  e.preventDefault();
  it.click();
});
function fitChat() {
  if (tab !== "chats" && tab !== "cands") return;
  const el = $(tab === "chats" ? "chatSplit" : "candSplit");
  const top = el.getBoundingClientRect().top + window.scrollY;
  el.style.height = `${Math.max(480, Math.floor(window.innerHeight - top - 12))}px`;
}
if (typeof ResizeObserver === "function") {
  const ro = new ResizeObserver(() => fitChat());
  ro.observe($("statusCard"));
  ro.observe(document.querySelector(".tabbar"));
  if ($("localErr")) ro.observe($("localErr"));
}
window.addEventListener("resize", fitChat);
let cqTimer;
$("cq").addEventListener("input", () => {
  clearTimeout(cqTimer);
  cqTimer = setTimeout(refreshChats, 250);
});
const SYNC_UI = { chat: ["chatSync", "chatSyncText"], like: ["likeSync", "likeSyncText"], comment: ["commentSync", "commentSyncText"] };
const syncBusy = {};
const syncErrs = {};
for (const [btnId] of Object.values(SYNC_UI)) $(btnId).dataset.tip = $(btnId).title;
function renderSyncBars() {
  if (!st) return;
  const m = st.modules || {};
  for (const [mod, [btnId, txtId]] of Object.entries(SYNC_UI)) {
    const x = m[mod] || {};
    const err = syncErrs[mod] && syncErrs[mod].until > Date.now() ? syncErrs[mod].msg : "";
    let text;
    let bad = false;
    if (err) {
      text = err;
      bad = true;
    } else if (m.blocked) {
      text = m.blocked;
      bad = true;
    } else if (x.state === "running") text = mod === "chat" && x.pending > 0 ? `正在同步，还要看 ${x.pending} 个会话…` : "正在同步…";
    else if (x.state === "queued") text = "排队中，马上同步…";
    else text = x.lastAt ? `上次同步 ${fmtTime(x.lastAt)}` : "还没同步过";
    const txt = $(txtId);
    if (txt.textContent !== text) txt.textContent = text;
    txt.className = `synctext ${bad ? "err" : "muted"}`;
    const btn = $(btnId);
    btn.disabled = !!m.blocked || !!syncBusy[mod] || x.state === "running" || x.state === "queued";
    btn.title = m.blocked || btn.dataset.tip || "";
  }
}
for (const b of document.querySelectorAll("button[data-sync]")) {
  b.addEventListener("click", async () => {
    const mod = b.dataset.sync;
    if (syncBusy[mod]) return;
    syncBusy[mod] = true;
    renderSyncBars();
    try {
      await send({ type: "syncModule", module: mod });
      delete syncErrs[mod];
    } catch (e) {
      syncErrs[mod] = { msg: e.message, until: Date.now() + 15e3 };
    }
    syncBusy[mod] = false;
    await refreshStatus();
    renderSyncBars();
  });
}
function resultText(a) {
  if (a.type === "pause") return "已暂停";
  if (a.type === "comment" && a.result === "already") return "之前评论过";
  return RESULT_TEXT[a.result] || STATUS_TEXT[a.result] || a.result || "";
}
function renderLog() {
  const only = $("onlyProblems").checked;
  const items = only ? logItems.filter(isProblem) : logItems;
  setHtml($("logRows"), items.map((a) => {
    const bad = isProblem(a);
    const tone = bad ? "danger" : /^(ok|qualified)$/.test(a.result) ? "ok" : "";
    return `<tr>
      <td class="muted nowrap">${fmtTime(a.at)}</td>
      <td class="nowrap">${esc(LOG_TYPE[a.type] || a.type)}</td>
      <td>${esc(a.target)}</td>
      <td><span class="tag ${tone}">${esc(resultText(a))}</span></td>
      <td class="detailcol">${esc(a.detail)}</td>
    </tr>`;
  }).join("") || `<tr><td colspan="5" class="muted">${only ? "最近没有出问题的记录" : "还没有记录"}</td></tr>`);
}
$("onlyProblems").addEventListener("change", renderLog);
const TABS = ["cands", "chats", "likes", "comments", "log"];
function switchTab(name) {
  if (!TABS.includes(name)) name = "cands";
  if (tab === "cands" || tab === "chats") selectedByTab[tab] = selected;
  tab = name;
  document.body.classList.toggle("fit", name === "chats" || name === "cands");
  document.body.classList.toggle("fit-engage", name === "likes" || name === "comments");
  document.body.classList.toggle("fit-log", name === "log");
  for (const b of document.querySelectorAll(".tabs button")) {
    const on = b.dataset.tab === name;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", String(on));
  }
  for (const t of TABS) $(`tab-${t}`).hidden = t !== name;
  if (name === "cands" || name === "chats") {
    const host = $(name === "chats" ? "chatSplit" : "candSplit");
    if ($("detail").parentElement !== host) host.appendChild($("detail"));
    $("detail").classList.add("wx-main");
    selected = selectedByTab[name];
    if (selected) {
      if (name === "chats" && detailTab.id !== selected) detailTab = { id: selected, tab: "chat" };
      showDetail(selected);
    } else {
      detailKey = "";
      shownId = "";
      detailPending = false;
      $("detail").innerHTML = `<div class="wx-empty">${name === "chats" ? "点左边一个人，看你们的对话" : "点左边一个人，看他的情况和对话"}</div>`;
    }
  }
  if (name === "log") {
    renderToday();
    refreshLog();
  } else if (name === "likes" || name === "comments") {
    refreshEngage(name);
  } else if (name === "chats") {
    refreshChats();
  } else {
    refreshList();
  }
  $("chips").hidden = name !== "cands";
  if (name === "chats" || name === "cands") requestAnimationFrame(fitChat);
  renderSyncBars();
}
for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => switchTab(b.dataset.tab));
document.querySelectorAll(".topbar nav a.on").forEach((a) => {
  a.addEventListener("click", (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
  });
});
window.addEventListener("hashchange", () => {
  if (location.hash === "#waiting" || location.hash === "#new") {
    switchTab("cands");
    selectFilter(location.hash.slice(1));
  } else if (location.hash === "#chats") {
    switchTab("chats");
  }
});
function tick() {
  if (tab === "cands") {
    refreshList();
    if (selected) showDetail(selected, true);
  } else if (tab === "chats") {
    refreshChats();
    if (selected) showDetail(selected, true);
  } else if (tab === "likes" || tab === "comments") {
    refreshEngage(tab);
  } else {
    refreshLog();
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  refreshStatus();
  tick();
});
async function init() {
  await refreshStatus();
  if (location.hash === "#new") filter = "new";
  else filter = location.hash === "#waiting" || st && st.waiting > 0 ? "waiting" : "all";
  renderChips();
  switchTab(location.hash === "#chats" ? "chats" : "cands");
  setInterval(() => {
    if (!document.hidden) refreshStatus();
  }, 2e3);
  setInterval(() => {
    if (!document.hidden) tick();
  }, 8e3);
}
init();
