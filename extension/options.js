import { send, esc, fmtTime } from "./lib/status.js";
import {
  newPosition,
  parseFeishuBaseUrl,
  AI_PRESETS,
  presetOf,
  configProblem,
  aiReady,
  aiUsable,
  feishuReady,
  normalizeSettings,
  novicePreset,
  DEFAULT_SETTINGS,
  normTime
} from "./lib/util.js";
import { rawMsg, stripRaw, aiErrText, fsText, fsErrText } from "./lib/humanize.js";
import { redlineHits } from "./lib/rules.js";
import { openConsole } from "./lib/nav.js";
import { CLEAN_ITEMS } from "./lib/clean.js";
const $ = (id) => document.getElementById(id);
const field = (k) => document.querySelector(`[data-k="${k}"]`);
const fields = [...document.querySelectorAll("[data-k]")];
let loaded = null;
let dirty = false;
let showCustom = false;
let blankPos = null;
let saving = 0;
let changedWhileSaving = false;
let feishuOn = false;
const busyBtns = new Set();
const getPath = (o, path) => path.split(".").reduce((x, k) => x == null ? void 0 : x[k], o);
function setPath(o, path, v) {
  const ks = path.split(".");
  let x = o;
  for (const k of ks.slice(0, -1)) x = x[k] = x[k] && typeof x[k] === "object" ? x[k] : {};
  x[ks[ks.length - 1]] = v;
}
const view = (s) => ({ ...s, pos: s.positions && s.positions[0] || (blankPos ||= newPosition()) });
function showScaled(el, val) {
  const scale = Number(el.dataset.scale);
  const n = Number(val);
  el.value = val == null || val === "" || !Number.isFinite(n) ? "" : String(Math.round(n / scale * 10) / 10);
  el._orig = val;
  el._shown = el.value;
}
function setEl(el, val) {
  if (el.type === "radio") el.checked = val === el.value;
  else if (el.type === "checkbox") el.checked = !!val;
  else if (el.dataset.scale) showScaled(el, val);
  else if (el.dataset.type === "list") el.value = (Array.isArray(val) ? val : []).join("\n");
  else el.value = val ?? "";
}
function readEl(el) {
  if (el.type === "radio") return el.checked ? el.value : void 0;
  if (el.type === "checkbox") return el.checked;
  if (el.dataset.scale) {
    if (el.value === el._shown) return el._orig;
    return el.value === "" ? void 0 : Number(el.value) * Number(el.dataset.scale);
  }
  if (el.type === "number") return el.value === "" ? void 0 : Number(el.value);
  if (el.dataset.type === "list") return el.value.split("\n").map((x) => x.trim()).filter(Boolean);
  return el.value;
}
let greetTouched = false;
function fill(s) {
  const v = view(s);
  for (const el of fields) setEl(el, getPath(v, el.dataset.k));
  $("allDay").checked = normTime(s.workHours.start) === normTime(s.workHours.end);
  $("greetSwitch").checked = s.mode === "auto" && !(s.novice && s.novice.enabled);
  greetTouched = false;
  $("aiPreset").value = presetOf(s.ai.screen);
  if (s.feishu.appId || s.feishu.baseUrl) $("feishuBox").open = true;
  refreshUi();
}
function collect() {
  const v = JSON.parse(JSON.stringify(view(loaded)));
  for (const el of fields) {
    const val = readEl(el);
    if (val !== void 0) setPath(v, el.dataset.k, val);
  }
  if (v.feishu && loaded.feishu && v.feishu.baseUrl !== loaded.feishu.baseUrl) {
    const b = parseFeishuBaseUrl(v.feishu.baseUrl);
    v.feishu.appToken = b.appToken;
    v.feishu.tableId = b.tableId;
  }
  if (v.novice && v.novice.enabled) v.mode = "screen_only";
  else if (greetTouched || loaded.mode !== "review") v.mode = $("greetSwitch").checked ? "auto" : "screen_only";
  const pos = v.pos;
  delete v.pos;
  v.positions = [pos, ...(loaded.positions || []).slice(1)];
  return v;
}
const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
const timeEls = () => [field("workHours.start"), field("workHours.end")];
const inboxTimeEls = () => [field("inboxCheck.start"), field("inboxCheck.end")];
const timeOk = (el) => HHMM.test(normTime(el.value));
function tidyTime(el) {
  const t = normTime(el.value);
  const v = HHMM.test(t) ? t.padStart(5, "0") : t;
  if (v === el.value) return false;
  el.value = v;
  return true;
}
for (const el of [...timeEls(), ...inboxTimeEls()]) {
  el.addEventListener("blur", () => {
    if (tidyTime(el)) markDirty();
  });
}
const tag = (tone, text) => `<span class="tag ${tone}">${esc(text)}</span>`;
const show = (id, on) => {
  $(id).hidden = !on;
};
function refreshUi() {
  if (!loaded) return;
  const n = normalizeSettings(collect());
  const noviceOn = !!n.novice.enabled;
  $("greetSwitch").disabled = noviceOn;
  $("allDay").disabled = noviceOn;
  show("noviceGreetNote", noviceOn);
  $("noviceHint").textContent = noviceOn
    ? `已开启：每天点赞 ${n.limits.likePerDay} 次、评论 ${n.limits.commentPerDay} 条、看主页 ${n.limits.profilePerDay} 个、搜索 ${n.limits.searchPerDay} 次；不自动私信，联系人私信额度是 ${n.limits.replyPerDay}，想手动回复可以调高。`
    : "开启后会自动套用保守额度；关闭后会恢复普通私信额度，但默认仍是「只搜索筛选」，要自动私信需另外打开私信。";
  const pos = n.positions[0] || {};
  const risk = redlineHits(pos.prompt || "");
  const riskWords = [...new Set(risk.map((x) => x.word).filter(Boolean))].slice(0, 4);
  const riskTip = $("promptRiskTip");
  riskTip.hidden = !riskWords.length;
  riskTip.textContent = riskWords.length ? `需求里有小红书高风险词：${riskWords.join("、")}。AI 不会照发这些内容，会改写或转人工。` : "";
  const before = ((loaded.positions || [])[0] || {}).prompt || "";
  const changed = !!before.trim() && (pos.prompt || "").trim() !== before.trim();
  const tip = $("promptChangeTip");
  if (tip) {
    tip.hidden = !changed;
    tip.textContent = changed ? "需求改了：保存后会按新需求重新判断还没联系的人；已经在聊的人不变。" : "";
  }
  const problem = configProblem(n);
  const aiOk = aiUsable(n.ai.screen);
  const fsOk = feishuReady(n.feishu);
  const enabledPos = n.positions.filter((p2) => p2.enabled);
  const aiBlocking = !aiOk && enabledPos.length > 0 && !enabledPos.some((p2) => p2.keywords.length);
  const hasKw = !!(pos.keywords && pos.keywords.length);
  const needOk = !!pos.enabled && (aiOk ? !!pos.prompt : true);
  const aiLack = aiReady(n.ai.screen) ? "密钥" : "接口地址或模型名";
  $("ready").innerHTML = [
    `<a href="${pos.enabled ? "#need" : "#findCard"}" class="${needOk ? "y" : "n"}">你想找谁</a>`,
    aiOk ? '<a href="#ai" class="y">AI</a>' : aiBlocking ? `<a href="#ai" class="n">${esc(aiLack === "密钥" ? "AI" : `AI（没填${aiLack}）`)}</a>` : '<a href="#ai" class="o">AI（没填：只会收集名单）</a>'
  ].join("");
  const hint = $("readyHint");
  const missing = [
    problem,
    aiBlocking && !problem && `填好「② AI 帮手」的${aiLack}就能开始；或者在「找人方式」里自己填搜索词，只收集名单。`
  ].filter(Boolean);
  if (missing.length) {
    hint.className = "hint err";
    hint.innerHTML = missing.map(esc).join("<br>");
  } else if (!aiOk) {
    hint.className = "hint";
    hint.textContent = "现在只收集名单。改完点底部「保存并开始」。";
  } else {
    hint.className = "hint ok";
    hint.textContent = "设置没问题。改完点底部「保存并开始」。";
  }
  $("needTag").innerHTML = !pos.enabled ? tag("danger", "已停用") : pos.prompt ? tag("ok", "有需求 ✓") : !aiOk && hasKw ? tag("ok", "按搜索词找 ✓") : tag("warn", "还没填");
  $("aiTag").innerHTML = aiOk ? tag("ok", "能用 ✓") : aiBlocking ? tag("danger", "没填，现在开始不了") : tag("muted", "没填");
  $("saveTag").innerHTML = n.local.enabled ? tag("ok", "已开启 ✓") : fsOk ? tag("ok", "只存飞书 ✓") : tag("muted", "可选");
  show("reviewNote", !greetTouched && loaded.mode === "review");
  show("commentNoteWarn", n.comment.enabled && !n.search.readSourceNote);
  show("noAiNote", !aiOk && !(aiBlocking && problem));
  $("noAiNote").className = aiBlocking ? "hint err" : "hint";
  $("noAiNote").textContent = aiBlocking ? `还没填 AI 的${aiLack}，现在开始不了；先去「② AI 帮手」填好。` : "还没填 AI：现在只收集名单。";
  const preset = $("aiPreset").value;
  const p = AI_PRESETS[preset];
  const local = p && !p.needKey;
  show("aiCustom", preset !== "deepseek" || showCustom);
  field("ai.screen.apiKey").placeholder = local ? "本机模型不用填" : "sk-…";
  $("keyHint").textContent = preset === "deepseek" ? "密钥只存本机；没有就去 DeepSeek 后台新建一个。" : local ? "本机模型不用填密钥。" : "密钥只存本机；本机模型不用填。";
  let badTime = false;
  for (const el of timeEls()) {
    const bad = !timeOk(el);
    el.classList.toggle("bad", bad);
    badTime ||= bad;
  }
  show("timeWarn", badTime);
  let badInbox = false;
  for (const el of inboxTimeEls()) {
    const bad = !timeOk(el);
    el.classList.toggle("bad", bad);
    badInbox ||= bad;
  }
  show("inboxTimeWarn", badInbox);
  const ic = n.inboxCheck;
  if (badInbox) {
    $("inboxEstimate").textContent = "";
  } else {
    const toMin = (t) => {
      const [h, m] = normTime(t).split(":").map(Number);
      return h * 60 + m;
    };
    const sMin = toMin(ic.start), eMin = toMin(ic.end);
    const win = sMin === eMin ? 1440 : (eMin - sMin + 1440) % 1440;
    const times = Math.round(win / ((ic.min + ic.max) / 2 || 1));
    const est = $("inboxEstimate");
    est.className = times > 120 ? "hint warn" : "hint";
    est.textContent = `按现在的设置，一天大约看 ${times} 次私信列表${times > 120 ? "（比较频繁，容易被当成脚本）" : ""}`;
  }
  show("greetWarn", Number(field("limits.greetPerDay").value) > 50);
  show("likeWarn", Number(field("limits.likePerDay").value) > 30);
  show("commentWarn", Number(field("limits.commentPerDay").value) > 10);
  const allDay = $("allDay").checked;
  show("hoursLine", !allDay);
  $("hoursHint").textContent = noviceOn
    ? "新手保护模式：浏览、点赞、评论都只在上面时间做，晚上不活动。"
    : allDay ? "24 小时都在找人、打招呼、回复、点赞、评论。" : "找人 24 小时都做；发消息、点赞、评论只在上面时间做。";
  show("delayWarn", field("pace.opDelayMin").value !== "" && Number(field("pace.opDelayMin").value) < 20);
  show("posOffWarn", !pos.enabled);
  const url = field("feishu.baseUrl").value.trim();
  const b = parseFeishuBaseUrl(url);
  const bp = $("baseParsed");
  bp.className = "hint" + (!url ? "" : b.appToken && b.tableId ? " ok" : " err");
  bp.textContent = !url ? "打开多维表格，复制浏览器地址栏里的链接贴到这里" : b.wiki ? "这是知识库（wiki）里的表格链接，请在表格里点「在新窗口打开」后复制 /base/ 开头的链接" : b.appToken && b.tableId ? "✓ 认出了表格" : "没认出表格，链接要包含 /base/… 和 ?table=…";
  const nt = field("feishu.notifyType").value;
  field("feishu.notifyId").placeholder = { chat_id: "群 ID，oc_ 开头", email: "name@公司.com", open_id: "ou_ 开头" }[nt] || "";
  $("notifyHint").textContent = nt === "chat_id" ? "要先把这个应用的机器人拉进群里。不填就不发通知。" : "不填就不发通知。";
  $("saveStart").disabled = !!problem;
  $("saveStart").title = problem || "保存并开始工作";
  $("saveLocalNow").textContent = n.local.enabled ? "立即保存" : "手动导出一次";
  $("saveLocalNow").title = n.local.enabled ? "会先保存上面的设置，再立即导出名单" : "本地保存关着；点这里可以手动导出一份名单（会先保存上面的设置）";
  $("openLocal").title = n.local.enabled ? "打开名单所在的文件夹" : "打开名单文件夹（本地保存现在关着）";
}
function setMsg(cls, text) {
  $("saveMsg").className = cls;
  $("saveMsg").textContent = text;
}
function markDirty() {
  dirty = true;
  setMsg("muted", "有改动还没保存");
  refreshUi();
}
function applyNovicePreset() {
  const p = novicePreset(loaded || {});
  for (const k of [
    "limits.greetPerDay", "limits.replyPerDay", "limits.likePerDay", "limits.commentPerDay",
    "limits.profilePerDay", "limits.notePerDay", "limits.searchPerDay",
    "pace.opDelayMin", "pace.opDelayMax", "pace.restEvery", "pace.restMin", "pace.restMax",
    "workHours.start", "workHours.end", "inboxCheck.start", "inboxCheck.end", "inboxCheck.min", "inboxCheck.max"
  ]) {
    const el = field(k);
    if (el) setEl(el, getPath(p, k));
  }
  field("novice.enabled").checked = true;
  field("like.enabled").checked = true;
  field("comment.enabled").checked = true;
  field("search.readSourceNote").checked = true;
  field("search.prescreen").checked = true;
  $("greetSwitch").checked = false;
  $("allDay").checked = false;
  greetTouched = true;
  markDirty();
}
for (const el of fields) {
  const ev = el.type === "checkbox" || el.type === "radio" || el.tagName === "SELECT" ? "change" : "input";
  el.addEventListener(ev, markDirty);
}
$("greetSwitch").addEventListener("change", () => {
  greetTouched = true;
  markDirty();
});
$("allDay").addEventListener("change", () => {
  const [st, en] = timeEls();
  if ($("allDay").checked) {
    st.value = "00:00";
    en.value = "00:00";
  } else if (normTime(st.value) === normTime(en.value)) {
    st.value = "09:30";
    en.value = "21:00";
  }
  markDirty();
});
field("novice.enabled").addEventListener("change", () => {
  if (field("novice.enabled").checked) {
    applyNovicePreset();
    return;
  }
  for (const k of ["limits.greetPerDay", "limits.replyPerDay"]) {
    const el = field(k);
    if (el && Number(el.value) === 0) setEl(el, getPath(DEFAULT_SETTINGS, k));
  }
  markDirty();
});
$("noviceApply").onclick = applyNovicePreset;
window.addEventListener("beforeunload", (e) => {
  if (!dirty) return;
  e.preventDefault();
  e.returnValue = "";
});
function ensureAiPermissions(v) {
  const origins = [...new Set([v.ai.screen.baseUrl, v.ai.chat.baseUrl].filter(Boolean).map((u) => {
    try {
      return new URL(u).origin + "/*";
    } catch {
      return null;
    }
  }).filter(Boolean))];
  if (!origins.length) return Promise.resolve(true);
  return chrome.permissions.request({ origins });
}
async function save() {
  if (!loaded) throw new Error("设置还没读出来，请稍等再试");
  for (const el of timeEls()) tidyTime(el);
  for (const el of inboxTimeEls()) tidyTime(el);
  const badTime = timeEls().find((el) => !timeOk(el));
  if (badTime) {
    refreshUi();
    revealField(badTime);
    badTime.focus();
    throw new Error("工作时间要写成 09:30 这样");
  }
  const badInbox = inboxTimeEls().find((el) => !timeOk(el));
  if (badInbox) {
    refreshUi();
    revealField(badInbox);
    badInbox.focus();
    throw new Error("检查私信的时段要写成 09:00 这样");
  }
  const v = collect();
  saving++;
  try {
    const granted = await ensureAiPermissions(v).catch(() => false);
    const res = await send({ type: "saveSettings", settings: v });
    loaded = res.settings;
    fill(loaded);
    dirty = false;
    show("conflictMsg", false);
    const nr = res.newRound;
    if (granted && nr) setMsg("ok", `已保存。还有 ${nr.rejudge + nr.retitle} 个没联系的人会按新需求重判；已聊的人不变。`);
    else if (granted) setMsg("ok", `已保存（${(new Date()).toLocaleTimeString()}）`);
    else setMsg("err", "已保存，但没拿到 AI 地址的访问权限。再保存一次并点「允许」。");
    refreshStatus();
    refreshKw();
    if (nr) for (const ms of [3e3, 8e3, 15e3, 3e4]) setTimeout(refreshKw, ms);
    return { settings: loaded, granted };
  } finally {
    if (--saving === 0 && changedWhileSaving) {
      changedWhileSaving = false;
      chrome.storage.local.get("settings").then(({ settings }) => applyStored(settings)).catch(() => {
      });
    }
  }
}
const stable = (o) => JSON.stringify(o, (k, v) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, v[x]])) : v);
function applyStored(raw) {
  if (!loaded) return;
  const next = normalizeSettings({ ...DEFAULT_SETTINGS, ...raw || {} });
  if (stable(next) === stable(loaded)) return;
  if (dirty) {
    show("conflictMsg", true);
    return;
  }
  loaded = next;
  fill(loaded);
  setMsg("muted", "设置在别处更新了，已经刷新");
  refreshStatus();
}
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.settings) return;
  if (saving) {
    changedWhileSaving = true;
    return;
  }
  applyStored(changes.settings.newValue);
});
$("saveStart").onclick = async () => {
  try {
    const { granted } = await save();
    if (!granted) {
      setMsg("err", "已保存，但没开始：没拿到 AI 地址的访问权限。再点「保存并开始」，点「允许」。");
      return;
    }
    const problem = configProblem(loaded);
    if (problem) throw new Error(problem);
    const st = await send({ type: "status" }).catch(() => null);
    const r = st && st.runner || {};
    if (r.paused && r.pauseKind === "limit" && !confirm("小红书刚提示操作太频繁。确定现在就继续吗？建议过几个小时再点。")) {
      setMsg("muted", "设置已保存，没有开始");
      return;
    }
    await send({ type: "start" });
    setMsg("ok", "已开始，可以关掉这个页面");
  } catch (e) {
    setMsg("err", e.message);
  }
};
async function runOut(btn, outId, fn, errText = rawMsg, busyText = "进行中…") {
  if (busyBtns.has(btn)) return;
  busyBtns.add(btn);
  btn.disabled = true;
  const out = $(outId);
  out.className = "out muted";
  out.title = "";
  out.textContent = "先保存…";
  try {
    try {
      await save();
    } catch (e) {
      out.className = "out err";
      out.textContent = `✗ 设置没保存成功，所以没往下做：${rawMsg(e)}`;
      return;
    }
    out.textContent = busyText;
    const r = await fn();
    out.className = "out ok";
    out.textContent = r;
  } catch (e) {
    out.className = "out err";
    out.textContent = errText(e);
    if (out.textContent !== rawMsg(e)) out.title = `详细原因：${rawMsg(e)}`;
  } finally {
    busyBtns.delete(btn);
    btn.disabled = btn === $("syncNow") ? !feishuOn : false;
  }
}
$("aiPreset").innerHTML = Object.entries(AI_PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join("") + '<option value="custom">其他（自己填接口地址）</option>';
$("aiPreset").onchange = () => {
  const p = AI_PRESETS[$("aiPreset").value];
  if (p) {
    field("ai.screen.baseUrl").value = p.baseUrl;
    field("ai.screen.model").value = p.model;
  }
  markDirty();
  if (!p || !p.model) field(p ? "ai.screen.model" : "ai.screen.baseUrl").focus();
};
$("showAiCustom").onclick = () => {
  showCustom = true;
  showPane("ai");
  history.replaceState(null, "", "#ai");
  refreshUi();
  requestAnimationFrame(() => {
    $("aiCustom").scrollIntoView({ block: "center", behavior: "smooth" });
    field("ai.screen.baseUrl").focus({ preventScroll: true });
  });
};
const testAi = (which, outId, btn) => runOut(btn, outId, async () => {
  const cfg = which === "chat" && aiReady(loaded.ai.chat) ? loaded.ai.chat : loaded.ai.screen;
  if (aiReady(cfg) && !aiUsable(cfg)) throw new Error("还没填密钥");
  const r = await send({ type: "testAi", which });
  const said = r.out && typeof r.out.reply === "string" && r.out.reply.trim();
  return `✓ 能用（${r.model ? r.model + "，" : ""}${(r.ms / 1e3).toFixed(1)} 秒）${said ? `：AI 说『${said}』` : ""}`;
}, aiErrText, "正在问 AI，一般几秒钟…");
$("testAiScreen").onclick = () => testAi("screen", "aiOut", $("testAiScreen"));
$("testAiChat").onclick = () => testAi("chat", "aiChatOut", $("testAiChat"));
$("restorePace").onclick = () => {
  const base = field("novice.enabled").checked ? novicePreset(DEFAULT_SETTINGS) : DEFAULT_SETTINGS;
  for (const el of $("paceSettings").querySelectorAll("[data-k]")) {
    const val = getPath(base, el.dataset.k);
    if (val !== void 0) setEl(el, val);
  }
  markDirty();
};
$("saveLocalNow").onclick = () => runOut($("saveLocalNow"), "localOut", async () => {
  const r = await send({ type: "saveLocal" });
  refreshStatus();
  if (r.error) throw new Error(r.error);
  if (r.busy) return "正在保存，稍等一下";
  return `✓ 已保存 ${r.rows} 人 → ${r.path}`;
});
$("openLocal").onclick = () => {
  $("localOut").textContent = "";
  send({ type: "openLocalFolder" }).catch((e) => {
    $("localOut").className = "out err";
    $("localOut").textContent = e.message;
  });
};
$("testFeishu").onclick = () => runOut($("testFeishu"), "fsOut", async () => {
  const r = await send({ type: "testFeishu" });
  const parts = ["✓ 飞书应用能连上"];
  parts.push(r.fields != null ? `表格能打开（现在有 ${r.fields} 列）` : "还没填表格链接，没测表格");
  parts.push(r.message ? "测试通知已发出，去飞书看看有没有收到" : "没填通知发给谁，所以没发测试通知");
  return parts.join("；");
}, fsErrText);
$("initFeishu").onclick = () => runOut($("initFeishu"), "fsOut", async () => {
  const r = await send({ type: "feishuInit" });
  const created = r.created || [], renamed = r.renamed || [];
  let t = created.length ? `✓ 新建了 ${created.length} 列：${created.join("、")}` : "✓ 表格的列都齐了，不用新建";
  if (renamed.length) t += `；第一列改名为「昵称」（原来叫「${renamed.map((x) => x.split(" → ")[0]).join("、")}」）`;
  return t;
}, fsErrText);
$("syncNow").onclick = () => runOut($("syncNow"), "syncOut", async () => {
  const r = await send({ type: "syncFeishu" });
  refreshStatus();
  if (r.busy) return "正在同步，稍等一下";
  if (r.skipped) throw new Error(r.skipped);
  return `✓ 同步好了：新增 ${r.created || 0} 行，更新 ${r.updated || 0} 行`;
}, fsErrText);
let cleanInfo = null;
function renderCleanList() {
  $("cleanList").innerHTML = CLEAN_ITEMS.map((it) => `
    <div class="setting wide">
      <div class="setting-main">
        <div class="setting-name">${esc(it.name)}</div>
        <div class="setting-desc">${esc(it.desc)}</div>
        <div class="hint" data-cleanstat="${it.key}"></div>
      </div>
      <div class="setting-value"><button class="small danger-text" data-clean="${it.key}">清理</button></div>
    </div>`).join("");
}
async function refreshClean() {
  cleanInfo = await send({ type: "cleanStats" }).catch(() => null);
  renderCleanList();
  let any = false;
  for (const it of CLEAN_ITEMS) {
    const st = cleanInfo && cleanInfo.items && cleanInfo.items[it.key];
    const n = st ? st.n : 0;
    if (n > 0) any = true;
    const stat = document.querySelector(`[data-cleanstat="${it.key}"]`);
    if (stat) stat.textContent = st ? st.text : "读取失败，刷新页面试试";
    const btn = document.querySelector(`[data-clean="${it.key}"]`);
    if (btn) btn.disabled = !st || n <= 0;
  }
  $("cleanAll").disabled = !any;
}
async function runClean(btn, scope) {
  if (busyBtns.has(btn)) return;
  const item = CLEAN_ITEMS.find((x) => x.key === scope) || { name: "全部数据" };
  const more = scope === "chat" ? "\n\n打过招呼、正在聊的人会标为「人工已接手」，AI 不再自动回。" : scope === "comment" ? "\n\n清完以后，插件可能给同一篇帖子再留一次言。" : "";
  const ask = scope === "all" ? "会删除全部候选人、私信、点赞、评论、主页和帖子数据、运行记录和今日计数，删了不能恢复。\n\n设置（需求、AI 密钥、飞书配置）会保留；飞书表格和下载目录里的 CSV 不会跟着删。\n\n确定清理？" : `清理「${item.name}」后不能恢复。${more}

确定清理？`;
  if (!window.confirm(ask)) return;
  busyBtns.add(btn);
  btn.disabled = true;
  const out = $("cleanOut");
  out.className = "out muted";
  out.textContent = "正在清理…";
  try {
    const r = await send({ type: "cleanData", scope });
    out.className = "out ok";
    out.textContent = `✓ ${item.name}：${r.text}${r.paused ? "。插件已暂停，要接着跑请点「开始 / 继续」" : ""}`;
    await refreshClean();
    refreshStatus();
    if (["all", "candidates", "browse"].includes(scope)) refreshKw();
  } catch (e) {
    out.className = "out err";
    out.textContent = `✗ 没清成：${e.message}`;
    await refreshClean();
  } finally {
    busyBtns.delete(btn);
  }
}
$("cleanList").addEventListener("click", (e) => {
  const b = e.target.closest("[data-clean]");
  if (b && !b.disabled) runClean(b, b.dataset.clean);
});
$("cleanAll").onclick = () => runClean($("cleanAll"), "all");
async function refreshStatus() {
  const st = await send({ type: "status" }).catch(() => null);
  if (!st) return;
  const r = st.runner || {};
  const rs = $("runState");
  rs.hidden = false;
  rs.className = `tag ${r.running ? r.paused ? "warn" : "ok" : "muted"}`;
  rs.textContent = r.running ? r.paused ? "已暂停" : "正在运行" : "没在运行";
  rs.title = r.paused && r.pauseReason ? r.pauseReason : "";
  const aiStop = !!(r.paused && r.pauseKind === "ai");
  if (aiStop) {
    const why = stripRaw(r.pauseReason || "") || "AI 用不了";
    $("aiPauseNote").textContent = `插件停下了：${why}${/[。！？.!?]$/.test(why) ? "" : "。"}` + (/继续/.test(why) ? "改好后点「保存并开始」。" : "改好后点「测试一下」，再点「保存并开始」。");
  }
  show("aiPauseNote", aiStop);
  const l = st.local || {};
  const parts = [];
  if (l.saving) parts.push("正在保存…");
  if (l.path) parts.push(`上次保存 ${fmtTime(l.lastSavedAt)}，${l.rows ?? 0} 人 → ${l.path}`);
  else if (!l.saving) parts.push(l.enabled ? "还没保存过（有候选人以后会自动保存）" : "没有开启");
  $("localStatus").textContent = "状态：" + parts.join("　");
  $("localErr").textContent = l.lastError ? `最近一次没存成（${fmtTime(l.lastErrorAt)}）：${l.lastError}` : "";
  show("localErr", !!l.lastError);
  const s = st.sync || {};
  if (st.feishuReady) {
    const sp = [`等待同步 ${s.pending ?? 0} 人`, `上次成功 ${s.lastSyncAt ? fmtTime(s.lastSyncAt) : "还没有"}`];
    if (s.syncing) sp.push("正在同步…");
    $("syncStatus").textContent = "同步状态：" + sp.join(" · ");
  } else {
    $("syncStatus").textContent = "同步状态：还没配好（填好应用 ID、密码、表格链接并保存后，会自动同步）";
  }
  const errs = [], raw = [];
  if (st.feishuReady && s.lastError) {
    errs.push(`同步出错（${fmtTime(s.lastErrorAt)}）：${fsText(s.lastError)}`);
    raw.push(`同步：${s.lastError}`);
  }
  if (s.lastNotifyError) {
    errs.push(`通知没发出去（${fmtTime(s.lastNotifyErrorAt)}）：${fsText(s.lastNotifyError)}`);
    raw.push(`通知：${s.lastNotifyError}`);
  }
  $("syncErr").innerHTML = errs.map(esc).join("<br>");
  $("syncErr").title = raw.length ? `详细原因：
${raw.join("\n")}` : "";
  show("syncErr", errs.length > 0);
  feishuOn = !!st.feishuReady;
  $("syncNow").disabled = !feishuOn || busyBtns.has($("syncNow"));
}
document.querySelector('.topbar nav a[href="console.html"]').addEventListener("click", (e) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  openConsole();
});
document.querySelectorAll(".topbar nav a.on").forEach((a) => {
  a.addEventListener("click", (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
  });
});
const PANES = ["need", "ai", "pace", "save", "clean", "chatCard", "findCard", "tech"];
const PANE_ALIAS = { limits: "pace" };
const tocLinks = [...document.querySelectorAll('#toc a[href^="#"]')];
let pane = "";
function showPane(id) {
  id = PANE_ALIAS[id] || id;
  if (!PANES.includes(id)) id = PANES[0];
  const changed = id !== pane;
  pane = id;
  for (const p of PANES) $(p).hidden = p !== id;
  if (id === "tech") $("tech").open = true;
  for (const a of tocLinks) a.classList.toggle("on", a.getAttribute("href") === `#${id}`);
  if (id === "clean") refreshClean();
  if (changed) window.scrollTo(0, 0);
}
function revealField(el) {
  const host = PANES.find((p) => $(p).contains(el));
  if (host) showPane(host);
}
function goHash() {
  const raw = decodeURIComponent(location.hash.slice(1));
  const id = PANE_ALIAS[raw] || raw;
  if (raw && raw !== id) history.replaceState(null, "", `#${id}`);
  if (!id || PANES.includes(id)) return showPane(id);
  const el = $(id);
  if (!el) return showPane(pane || PANES[0]);
  revealField(el);
  if (id === "feishuBox") el.open = true;
  el.scrollIntoView({ block: "start" });
}
window.addEventListener("hashchange", goHash);
document.addEventListener("click", (e) => {
  if (e.target.closest('a[href^="#"]')) setTimeout(goHash, 0);
});
showPane(PANES[0]);
let kwInfo = null;
let kwBusy = false;
async function refreshKw() {
  try {
    kwInfo = await send({ type: "keywordInfo" });
  } catch {
    kwInfo = null;
  }
  renderKw();
}
function renderKw() {
  const promptEdited = loaded && field("pos.prompt") && field("pos.prompt").value.trim() !== String((loaded.positions[0] || {}).prompt || "").trim();
  const k = kwInfo || { source: "none", keywords: [] };
  const old = k.source === "ai" && k.stale;
  $("kwList").innerHTML = k.keywords.length ? k.keywords.map((w) => `<span class="tag${old ? " old" : ""}">${esc(w)}</span>`).join("") : '<span class="muted">还没想过</span>';
  $("kwPlan").hidden = k.source === "user";
  $("kwPlan").disabled = kwBusy || promptEdited || !(loaded && aiUsable(loaded.ai.screen));
  const hint = $("kwHint");
  hint.className = "hint";
  hint.hidden = false;
  if (kwBusy) hint.textContent = "正在想搜索词…";
  else if (promptEdited) {
    hint.className = "hint warn";
    hint.textContent = "保存后会按新需求重想搜索词。";
  } else if (k.source === "user") hint.textContent = "你自己填的搜索词，AI 不会改。";
  else if (old) {
    hint.className = "hint warn";
    hint.textContent = "这些是旧需求想的，保存后会重想。";
  } else if (k.source === "ai") hint.textContent = "";
  else hint.textContent = loaded && aiUsable(loaded.ai.screen) ? "开始后 AI 会按需求想搜索词。" : "填好 AI 后，AI 会按需求想搜索词。";
  hint.hidden = !hint.textContent;
}
$("kwPlan").onclick = async () => {
  kwBusy = true;
  renderKw();
  try {
    kwInfo = await send({ type: "planKeywords" });
  } catch (e) {
    setMsg("err", `AI 没想出搜索词。${aiErrText(e)}`);
  } finally {
    kwBusy = false;
    renderKw();
  }
};
field("pos.prompt").addEventListener("input", renderKw);
send({ type: "getSettings" }).then(({ settings }) => {
  loaded = settings;
  fill(settings);
  refreshStatus();
  refreshKw();
  goHash();
  setInterval(() => {
    if (!document.hidden) refreshStatus();
  }, 5e3);
}).catch((e) => setMsg("err", `读取设置失败：${e.message}`));
