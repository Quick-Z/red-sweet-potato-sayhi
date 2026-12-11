import { send, describe } from "./lib/status.js";
import { openOptions, openConsole } from "./lib/nav.js";
import { fsText, stripRaw } from "./lib/humanize.js";
import { inWorkHours } from "./lib/rules.js";
const $ = (id) => document.getElementById(id);
const BLOCKED = ["login", "verify", "limit"];
const BLOCKED_TEXT = {
  verify: "小红书要你完成验证。请打开小红书窗口完成验证，再点下面的「我处理好了，继续」。插件不会自己处理验证码。",
  login: "小红书的登录失效了。请打开小红书窗口重新登录，再点下面的「我处理好了，继续」。",
  limit: "小红书提示操作太频繁。建议过几个小时或明天再继续，马上继续可能被限制得更严重。"
};
const LIMIT_ASK = "小红书刚提示操作太频繁。确定现在就继续吗？建议过几个小时再点。";
const ASK_MS = 1e4;
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "onclick") el.addEventListener("click", v);
    else el.setAttribute(k, v);
  }
  for (const kid of kids) if (kid != null && kid !== "") el.append(kid);
  return el;
}
async function goOptions(hash) {
  await openOptions(hash);
  window.close();
}
async function goConsole(hash) {
  await openConsole(hash);
  window.close();
}
function showErr(msg) {
  $("mainErr").textContent = msg || "";
  $("mainErr").hidden = !msg;
}
async function focusWorker() {
  showErr("");
  try {
    await send({ type: "focusWorker" });
    window.close();
  } catch (e) {
    showErr(e.message);
  }
}
function fsTitle(m) {
  const t = fsText(m).replace(/(照|见)上面第/g, "$1设置页飞书说明里的第");
  if (!/把鼠标停在这里/.test(t)) return t;
  const head = t.replace(/[，,]?\s*把鼠标停在这里能看到原因/, "");
  const more = stripRaw(m).replace(/^飞书接口报错 -?\d+\s*[：:]?\s*/, "").trim();
  return more ? `${head}
${more}` : head;
}
const clipText = (s, n) => {
  const chars = Array.from(String(s ?? "").replace(/\s+/g, " ").trim());
  return chars.length > n ? `${chars.slice(0, n).join("")}…` : chars.join("");
};
function newMsgNext(st) {
  const r = st.runner || {};
  if (!(st.mode === "auto" && st.aiOn)) return "插件会把消息记下来，不会自动回复";
  if (st.configProblem) return "设置还没填好，填好以后插件才会去看并回复";
  if (!r.running) return "插件没在运行，点「开始」后会去看并回复";
  if (r.paused) return "插件暂停中，点「继续」后会去看并回复";
  const wh = st.workHours;
  if (r.phase === "offhours" || wh && wh.start && wh.end && !inWorkHours(new Date(), wh)) return "现在是下班时间，到了工作时间插件会去看并回复";
  if (r.phase === "rest") return "插件休息完就会去看";
  if (r.phase === "yield") return "你切到别的标签页后插件会去看";
  return "插件马上会去看";
}
const needsSetup = (st) => !!st.configProblem && (!st.runner.running || st.runner.paused && st.runner.pauseKind === "config");
function modeTag(st) {
  if (needsSetup(st)) return { cls: "tag warn", text: "还不能开始", title: "设置还没填好，点下面的「去设置」" };
  if (!st.aiOn) return { cls: "tag warn", text: "只收集名单", title: "还没填 AI 密钥，只把搜到的人记下来" };
  if (st.novice) return { cls: "tag warn", text: "新手保护", title: "只浏览、点赞、少量评论，不自动私信" };
  return null;
}
const SWITCHES = [["swGreet", "greet"], ["swLike", "like"], ["swComment", "comment"]];
const switching = new Set();
function renderSwitches(st) {
  const sw = st.switches || { greet: st.mode === "auto", like: true, comment: true };
  const novice = !!st.novice;
  for (const [id, key] of SWITCHES) {
    if (switching.has(key)) continue;
    $(id).checked = !!sw[key];
    $(id).disabled = key === "greet" && novice;
  }
  const hint = !st.aiOn ? "" : novice ? "新手保护模式：只浏览、点赞、少量评论，不自动私信" : !sw.greet && !sw.like && !sw.comment ? "三项都关着：只找人、判断合不合适，不发私信、不点赞、不评论" : !sw.greet ? "私信关着：不打招呼、不自动回，有人回复会提醒你" : "";
  setText("linesHint", hint);
  $("linesHint").hidden = !hint;
}
for (const [id, key] of SWITCHES) {
  $(id).addEventListener("change", async (e) => {
    const el = e.target;
    const on = el.checked;
    switching.add(key);
    el.disabled = true;
    showErr("");
    try {
      await send({ type: "setSwitches", [key]: on });
    } catch (err) {
      el.checked = !on;
      showErr(err.message);
    } finally {
      switching.delete(key);
      el.disabled = false;
      refresh();
    }
  });
}
function bannerList(st) {
  const r = st.runner;
  const list = [];
  if (r.paused && BLOCKED.includes(r.pauseKind)) {
    list.push({
      tone: "danger",
      text: [BLOCKED_TEXT[r.pauseKind]],
      btn: "打开小红书窗口",
      onClick: focusWorker
    });
  }
  if (r.paused && r.pauseKind === "ai") {
    list.push({
      tone: "danger",
      text: [`AI 用不了了：${stripRaw(r.pauseReason) || "请到设置页「AI 帮手」里检查"}`],
      btn: "去设置",
      onClick: () => goOptions("ai")
    });
  }
  if (st.waiting > 0) {
    const asking2 = dismissAskUntil > Date.now();
    list.push({
      tone: "danger",
      action: true,
      text: ["有 ", h("b", {}, String(st.waiting)), " 个人等你处理"],
      btn: "去看看",
      onClick: () => goConsole("waiting"),
      clear: {
        text: asking2 ? "再点一次" : "全部标为已处理",
        title: asking2 ? "再点一次，确认把他们都标为已处理" : "把他们都标为已处理，不再提醒（插件本来就不会再给他们发消息）",
        onClick: async () => {
          if (!asking2) {
            dismissAskUntil = Date.now() + 5e3;
            refresh();
            return;
          }
          dismissAskUntil = 0;
          await send({ type: "dismissWaiting" }).catch((e) => showErr(e.message));
          refresh();
        }
      }
    });
  }
  const fresh = (st.newMessages || []).filter((m) => (m.at || 0) > dismissNewAt);
  if (fresh.length) {
    const first = fresh[0];
    list.push({
      tone: "info",
      action: true,
      text: ["有 ", h("b", {}, String(fresh.length)), ` 个人发来新消息：${first.nickname || "（没有昵称）"}：「${clipText(first.text, 20)}」。${newMsgNext(st)}`],
      title: fresh.slice(0, 5).map((m) => `${m.nickname || "（没有昵称）"}：${clipText(m.text, 60)}`).join("\n") + (fresh.length > 5 ? `
……还有 ${fresh.length - 5} 个人` : ""),
      btn: "去看看",
      onClick: () => goConsole("new"),
      clear: {
        text: "不再提醒",
        title: "不再显示这条提示。插件照样会去看他们的消息并回复；有新的消息还会再提示",
        onClick: () => {
          dismissNewAt = Math.max(0, ...(st.newMessages || []).map((m) => m.at || 0));
          chrome.storage.local.set({ uiDismiss: { newMsgAt: dismissNewAt } }).catch(() => {
          });
          refresh();
        }
      }
    });
  }
  const local = st.local || {};
  if (local.enabled && local.lastError) {
    list.push({
      tone: "warn",
      text: ["名单没能存到电脑"],
      title: `原因：${local.lastError}`,
      btn: "看看",
      onClick: () => goOptions("save")
    });
  }
  const sync = st.sync || {};
  const syncWhy = st.feishuReady && sync.lastError ? fsTitle(sync.lastError) : "";
  const notifyWhy = sync.lastNotifyError ? fsTitle(sync.lastNotifyError) : "";
  if (syncWhy || notifyWhy) {
    list.push({
      tone: "warn",
      text: [syncWhy ? "飞书同步出错" : "飞书通知没发出去"],
      title: syncWhy && notifyWhy ? `同步：${syncWhy}
通知：${notifyWhy}` : syncWhy || notifyWhy,
      btn: "看看",
      onClick: () => goOptions("save")
    });
  }
  if (!st.aiOn && !r.running && !st.configProblem) {
    list.push({
      tone: "warn",
      text: ["还没填 AI 密钥：现在只会收集名单，不会筛选和打招呼"],
      btn: "去填",
      onClick: () => goOptions("ai")
    });
  }
  const goal = st.goal || {};
  if (goal.reached && !/达到目标/.test(st.runner.phaseInfo || "")) {
    list.push({
      tone: "ok",
      text: ["已经有 ", h("b", {}, String(goal.interested || 0)), goal.engage ? " 人有意向，达到目标了：不再打招呼；刷帖、点赞、评论照常，已经在聊的会接着回复" : " 人有意向，达到目标了：不再找新的人、不再打招呼，已经在聊的会接着回复"]
    });
  }
  return list.slice(0, 2);
}
let bannerKey = "";
let dismissNewAt = 0;
let dismissAskUntil = 0;
chrome.storage.local.get("uiDismiss").then(({ uiDismiss }) => {
  dismissNewAt = uiDismiss && uiDismiss.newMsgAt || 0;
}).catch(() => {
});
function renderBanners(st) {
  const list = bannerList(st);
  const key = JSON.stringify(list.map((b) => [b.tone, b.action, b.btn, b.title, b.text.map((t) => typeof t === "string" ? t : t.textContent), b.clear && b.clear.text]));
  if (key === bannerKey) return;
  bannerKey = key;
  $("banners").replaceChildren(...list.map((b) => {
    const btn = b.btn ? h("button", { type: "button" }, b.btn) : null;
    const clr = b.clear ? h("button", { type: "button", class: "ghost small", title: b.clear.title || "" }, b.clear.text) : null;
    if (clr) clr.addEventListener("click", (e) => {
      e.stopPropagation();
      b.clear.onClick();
    });
    const el = h("div", { class: `banner ${b.tone}${b.action ? " action" : ""}`, title: b.title }, h("div", { class: "txt" }, ...b.text), ...clr ? [clr] : [], btn);
    if (b.onClick) (b.action ? el : btn).addEventListener("click", b.onClick);
    return el;
  }));
}
function stateDetail(st, d) {
  const r = st.runner;
  if (r.paused) {
    if (BLOCKED.includes(r.pauseKind)) {
      const why = String(r.pauseReason || "").trim();
      return why && !/[。！？.!?]$/.test(why) ? `${why}。` : why;
    }
    if (r.pauseKind === "ai") return "";
    if (r.pauseKind === "config" && st.configProblem) return st.configProblem;
  }
  return d.detail || "";
}
function mainButton(st) {
  const r = st.runner;
  if (needsSetup(st)) {
    return { text: "去设置", primary: true, hint: r.running ? "" : st.configProblem, run: () => goOptions() };
  }
  if (!r.running) return { text: "开始", primary: true, run: () => control("start") };
  if (!r.paused) return { text: "暂停", primary: false, run: () => control("pause") };
  if (r.pauseKind === "limit") return { text: "我知道了，继续", primary: true, ask: LIMIT_ASK, run: () => control("start") };
  if (BLOCKED.includes(r.pauseKind)) return { text: "我处理好了，继续", primary: true, run: () => control("start") };
  return { text: "继续", primary: true, run: () => control("start") };
}
let mainBtn = null;
let busy = false;
let askUntil = 0;
let asking = false;
async function control(type) {
  await send({ type });
  if (inflight) await inflight;
  await refresh();
}
$("main").addEventListener("click", async (e) => {
  if (e.detail > 1 && !asking) return;
  if (busy || !mainBtn) return;
  const m = mainBtn;
  busy = true;
  $("main").disabled = true;
  showErr("");
  try {
    if (m.ask && !asking) {
      askUntil = Date.now() + ASK_MS;
      renderMain(m);
      return;
    }
    askUntil = 0;
    await m.run();
  } catch (err) {
    showErr(err.message || String(err));
  } finally {
    setTimeout(() => {
      busy = false;
      $("main").disabled = false;
    }, 800);
  }
});
function renderMain(m) {
  mainBtn = m;
  asking = !!m.ask && askUntil > Date.now();
  if (!asking) askUntil = 0;
  const btn = $("main");
  const text = asking ? "确定，现在就继续" : m.text;
  if (btn.textContent !== text) btn.textContent = text;
  btn.classList.toggle("primary", asking ? false : m.primary);
  if (!busy) btn.disabled = false;
  const hint = asking ? m.ask : m.hint || "";
  const hintEl = $("mainHint");
  if (hintEl.textContent !== hint) hintEl.textContent = hint;
  hintEl.classList.toggle("ask", asking);
  hintEl.hidden = !hint;
}
function setText(id, text) {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
}
function render(st) {
  const tag = modeTag(st);
  const modeEl = $("mode");
  modeEl.hidden = !tag;
  if (tag) {
    modeEl.className = tag.cls;
    modeEl.title = tag.title;
    setText("mode", tag.text);
  }
  renderSwitches(st);
  const d = describe(st);
  const detail = stateDetail(st, d);
  const dotTone = d.tone === "run" && st.waiting > 0 ? "warn" : d.tone;
  $("dot").className = `dot ${dotTone}`;
  setText("stateTitle", d.title);
  setText("stateDetail", detail);
  $("stateDetail").hidden = !detail;
  renderBanners(st);
  renderMain(mainButton(st));
  const c = st.counters || {};
  const greet = $("sGreet");
  const max = st.limits?.greetPerDay ?? "–";
  const greetText = `${c.greet || 0}/${max}`;
  if (greet.dataset.v !== greetText) {
    greet.dataset.v = greetText;
    greet.replaceChildren(String(c.greet || 0), h("small", {}, `/${max}`));
  }
  setText("sReplied", String(c.replied || 0));
  setText("sFound", String(c.found || 0));
  setText("sQualified", String(c.qualified || 0));
}
let failures = 0;
let inflight = null;
function refresh() {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const st = await send({ type: "status" });
      failures = 0;
      render(st);
    } catch {
      if (++failures >= 3) {
        $("dot").className = "dot warn";
        setText("stateTitle", "插件后台没有响应");
        setText("stateDetail", "稍等几秒。一直这样的话，把浏览器关掉再打开试试");
        $("stateDetail").hidden = false;
      }
    }
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}
$("console").addEventListener("click", () => goConsole());
$("options").addEventListener("click", () => goOptions());
refresh();
setInterval(refresh, 1e3);
