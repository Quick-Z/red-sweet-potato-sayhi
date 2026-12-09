const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const randInt = (min, max) => {
  const lo = Math.min(min, max), hi = Math.max(min, max);
  return Math.round(lo + Math.random() * (hi - lo));
};
const pad = (n, w = 2) => String(n).padStart(w, "0");
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clip = (s, n) => {
  const t = String(s ?? "");
  return t.length > n ? t.slice(0, n) + "…" : t;
};
const MODES = { screen_only: "只搜索筛选", review: "发消息前人工审核", auto: "全自动" };
const DEFAULT_HANDOFF_RULES = [
  "对方问薪资、待遇、社保等细节",
  "对方想约面试、问面试时间地点",
  "对方要发简历或作品集",
  "对方要交换微信、电话等联系方式",
  "你回答不了的问题",
  "对方情绪不好、不耐烦或有投诉倾向"
].join("\n");
function newPosition() {
  return {
    id: "p" + Date.now().toString(36),
    name: "",
    prompt: "",
    keywords: [],
    examples: [],
    target: 0,
    enabled: true
  };
}
const EXAMPLE_POSITION = {
  name: "",
  prompt: "找设计师（室内、平面、视觉、家居都行），简单打个招呼就好：每次只说「你好」「hi」「hello」「嗨」「您好」里的一个，不要介绍工作，不要多说别的。对方回复后，根据对方说的内容自然聊两句，最多 3 轮。",
  keywords: [],
  examples: [],
  target: 0,
  enabled: true
};
const AI_PRESETS = {
  deepseek: { label: "DeepSeek（推荐）", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-flash", needKey: true },
  ollama: { label: "本机 Ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:32b", needKey: false },
  lmstudio: { label: "本机 LM Studio", baseUrl: "http://127.0.0.1:1234/v1", model: "", needKey: false }
};
function presetOf(cfg) {
  const u = String(cfg && cfg.baseUrl || "").replace(/\/+$/, "");
  return Object.keys(AI_PRESETS).find((k) => AI_PRESETS[k].baseUrl === u) || "custom";
}
const isLocalUrl = (u) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(String(u || ""));
const DAILY_MAX = 99999;
const NOVICE_LIMITS = {
  greetPerDay: 0,
  replyPerDay: 0,
  likePerDay: 5,
  commentPerDay: 2,
  profilePerDay: 15,
  notePerDay: 30,
  searchPerDay: 5
};
const NOVICE_PACE = { opDelayMin: 90, opDelayMax: 240, restEvery: 5, restMin: 15 * 60, restMax: 30 * 60 };
const NOVICE_HOURS = { start: "10:00", end: "20:00" };
const DEFAULT_SETTINGS = {
  mode: "auto",
  novice: { enabled: false },
  guardRecruit: true,
  company: { name: "", intro: "" },
  maxAiRounds: 3,
  inboxCheck: { start: "09:00", end: "21:00", min: 5, max: 10 },
  handoffRules: DEFAULT_HANDOFF_RULES,
  bannedWords: [],
  limits: {
    greetPerDay: 50,
    replyPerDay: 100,
    profilePerDay: 60,
    notePerDay: 120,
    searchPerDay: 20,
    likePerDay: 30,
    commentPerDay: 10
  },
  like: { enabled: true },
  comment: { enabled: true },
  pace: {
    opDelayMin: 25,
    opDelayMax: 70,
    restEvery: 20,
    restMin: 180,
    restMax: 480
  },
  workHours: { start: "00:00", end: "00:00" },
  replyDelay: { min: 2, max: 10 },
  noReplyDays: 3,
  search: {
    sortNewest: true,
    scrolls: 3,
    maxNewPerSearch: 30,
    minPool: 5,
    researchHours: 2,
    prescreen: true,
    readSourceNote: true,
    minScore: 60,
    maxBacklog: 100
  },
  ai: {
    screen: { baseUrl: "https://api.deepseek.com/v1", apiKey: "", model: "deepseek-flash", jsonMode: true },
    chat: { baseUrl: "", apiKey: "", model: "", jsonMode: true },
    timeoutSec: 180,
    thinking: false
  },
  feishu: {
    appId: "",
    appSecret: "",
    baseUrl: "",
    appToken: "",
    tableId: "",
    notifyType: "chat_id",
    notifyId: "",
    reportTime: "20:00",
    syncTitleRejects: false
  },
  local: { enabled: true, folder: "小红助手" },
  positions: [{ ...EXAMPLE_POSITION, id: "default", examples: [], target: 5, enabled: true }]
};
function novicePreset(base = DEFAULT_SETTINGS) {
  const s = base && typeof base === "object" ? base : {};
  return {
    ...DEFAULT_SETTINGS,
    ...s,
    mode: "screen_only",
    novice: { enabled: true },
    like: { ...DEFAULT_SETTINGS.like, ...(s.like || {}), enabled: true },
    comment: { ...DEFAULT_SETTINGS.comment, ...(s.comment || {}), enabled: true },
    limits: { ...DEFAULT_SETTINGS.limits, ...(s.limits || {}), ...NOVICE_LIMITS },
    pace: { ...DEFAULT_SETTINGS.pace, ...(s.pace || {}), ...NOVICE_PACE },
    workHours: { ...NOVICE_HOURS },
    inboxCheck: { ...DEFAULT_SETTINGS.inboxCheck, ...(s.inboxCheck || {}), ...NOVICE_HOURS, min: 30, max: 60 },
    search: { ...DEFAULT_SETTINGS.search, ...(s.search || {}), prescreen: true, readSourceNote: true }
  };
}
const num = (v, d, lo, hi) => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.min(Math.max(x, lo), hi) : d;
};
const int = (v, d, lo, hi) => Math.round(num(v, d, lo, hi));
const str = (v, d = "", max = 5e3) => v == null ? d : String(v).slice(0, max);
const bool = (v, d) => v === void 0 || v === null ? d : !!v;
const normTime = (v) => String(v ?? "").trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248)).replace(/[：．.。]/g, ":");
const hhmm = (v, d) => {
  const t = normTime(v);
  return /^([01]?\d|2[0-3]):[0-5]\d$/.test(t) ? t.padStart(5, "0") : d;
};
const splitList = (v) => (Array.isArray(v) ? v : String(v || "").split(/[\n,，;；]+/)).map((s) => String(s).trim()).filter(Boolean);
function safeFolder(v) {
  return String(v ?? "").split(/[\\/]+/).map((x) => x.replace(/[:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "")).filter((x) => x && x !== "." && x !== "..").join("/").slice(0, 100);
}
function normAi(a = {}) {
  return {
    baseUrl: str(a.baseUrl).trim().replace(/\/+$/, ""),
    apiKey: str(a.apiKey).trim(),
    model: str(a.model).trim(),
    jsonMode: bool(a.jsonMode, true)
  };
}
function normalizePosition(p = {}) {
  const base = newPosition();
  const oldPrompt = [
    p.jd && `想找的人或想说的话：
${p.jd}`,
    p.must && `必须满足：
${p.must}`,
    p.plus && `加分项：
${p.plus}`,
    p.exclude && `排除条件：
${p.exclude}`
  ].filter(Boolean).join("\n");
  return {
    id: str(p.id) || base.id,
    name: str(p.name, "", 100).trim(),
    prompt: (str(p.prompt, "", 4e3).trim() || oldPrompt).slice(0, 4e3),
    keywords: [...new Set(splitList(p.keywords))].slice(0, 50),
    examples: splitList(p.examples).filter((u) => /xiaohongshu\.com\/user\/profile\//.test(u)).slice(0, 5),
    target: int(p.target, 0, 0, 1e4),
    enabled: bool(p.enabled, true)
  };
}
function parseFeishuBaseUrl(url) {
  const s = String(url || "");
  const app = s.match(/\/base\/([A-Za-z0-9]+)/);
  const table = s.match(/[?&]table=(tbl[A-Za-z0-9]+)/);
  return { appToken: app ? app[1] : "", tableId: table ? table[1] : "", wiki: /\/wiki\//.test(s) };
}
function normalizeSettings(s = {}) {
  const D = DEFAULT_SETTINGS;
  const l = s.limits || {}, p = s.pace || {}, w = s.workHours || {}, r = s.replyDelay || {}, se = s.search || {};
  const ai = s.ai || {}, fs = s.feishu || {};
  const ic = s.inboxCheck || {};
  const legacyCheck = s.messageCheckMin != null ? int(s.messageCheckMin, 5, 3, 120) : null;
  const out = {
    mode: Object.hasOwn(MODES, s.mode) ? s.mode : D.mode,
    novice: { enabled: bool(s.novice && s.novice.enabled, D.novice.enabled) },
    guardRecruit: bool(s.guardRecruit, D.guardRecruit),
    company: { name: str(s.company?.name, "", 100).trim(), intro: str(s.company?.intro, "", 2e3) },
    maxAiRounds: int(s.maxAiRounds, D.maxAiRounds, 0, 20),
    inboxCheck: {
      start: hhmm(ic.start, D.inboxCheck.start),
      end: hhmm(ic.end, D.inboxCheck.end),
      min: int(ic.min, legacyCheck ?? D.inboxCheck.min, 3, 120),
      max: int(ic.max, legacyCheck ?? D.inboxCheck.max, 3, 120)
    },
    handoffRules: str(s.handoffRules, D.handoffRules, 3e3) || D.handoffRules,
    bannedWords: [...new Set(splitList(s.bannedWords))].slice(0, 200),
    limits: {
      greetPerDay: int(l.greetPerDay, D.limits.greetPerDay, 0, DAILY_MAX),
      replyPerDay: int(l.replyPerDay, D.limits.replyPerDay, 0, DAILY_MAX),
      profilePerDay: int(l.profilePerDay, D.limits.profilePerDay, 0, 500),
      notePerDay: int(l.notePerDay, D.limits.notePerDay, 0, 500),
      searchPerDay: int(l.searchPerDay, D.limits.searchPerDay, 0, 200),
      likePerDay: int(l.likePerDay, D.limits.likePerDay, 0, DAILY_MAX),
      commentPerDay: int(l.commentPerDay, D.limits.commentPerDay, 0, DAILY_MAX)
    },
    like: { enabled: bool(s.like && s.like.enabled, D.like.enabled) },
    comment: { enabled: bool(s.comment && s.comment.enabled, D.comment.enabled) },
    pace: {
      opDelayMin: num(p.opDelayMin, D.pace.opDelayMin, 10, 3600),
      opDelayMax: num(p.opDelayMax, D.pace.opDelayMax, 10, 3600),
      restEvery: int(p.restEvery, D.pace.restEvery, 0, 1e3),
      restMin: num(p.restMin, D.pace.restMin, 0, 7200),
      restMax: num(p.restMax, D.pace.restMax, 0, 7200)
    },
    workHours: {
      start: hhmm(w.start, D.workHours.start),
      end: hhmm(w.end, D.workHours.end)
    },
    replyDelay: { min: num(r.min, D.replyDelay.min, 0, 600), max: num(r.max, D.replyDelay.max, 0, 600) },
    noReplyDays: int(s.noReplyDays, D.noReplyDays, 1, 60),
    search: {
      sortNewest: bool(se.sortNewest, D.search.sortNewest),
      scrolls: int(se.scrolls, D.search.scrolls, 0, 10),
      maxNewPerSearch: int(se.maxNewPerSearch, D.search.maxNewPerSearch, 1, 200),
      minPool: int(se.minPool, D.search.minPool, 1, 200),
      researchHours: num(se.researchHours, D.search.researchHours, 0.5, 24 * 30),
      prescreen: bool(se.prescreen, D.search.prescreen),
      readSourceNote: bool(se.readSourceNote, D.search.readSourceNote),
      minScore: int(se.minScore, D.search.minScore, 0, 100),
      maxBacklog: int(se.maxBacklog, D.search.maxBacklog, 1, 1e4)
    },
    ai: {
      screen: normAi(ai.screen),
      chat: normAi(ai.chat),
      timeoutSec: int(ai.timeoutSec, D.ai.timeoutSec, 20, 900),
      thinking: bool(ai.thinking, D.ai.thinking)
    },
    feishu: {
      appId: str(fs.appId).trim(),
      appSecret: str(fs.appSecret).trim(),
      baseUrl: str(fs.baseUrl).trim(),
      appToken: "",
      tableId: "",
      notifyType: ["chat_id", "email", "open_id"].includes(fs.notifyType) ? fs.notifyType : D.feishu.notifyType,
      notifyId: str(fs.notifyId).trim(),
      reportTime: hhmm(fs.reportTime, D.feishu.reportTime),
      syncTitleRejects: bool(fs.syncTitleRejects, D.feishu.syncTitleRejects)
    },
    local: {
      enabled: bool(s.local && s.local.enabled, D.local.enabled),
      folder: safeFolder(s.local && s.local.folder) || D.local.folder
    },
    positions: (Array.isArray(s.positions) ? s.positions : []).map(normalizePosition)
  };
  if (!out.ai.screen.baseUrl && !out.ai.screen.model) out.ai.screen = { ...out.ai.screen, baseUrl: D.ai.screen.baseUrl, model: D.ai.screen.model };
  const parsed = parseFeishuBaseUrl(out.feishu.baseUrl);
  out.feishu.appToken = parsed.appToken || str(fs.appToken).trim();
  out.feishu.tableId = parsed.tableId || str(fs.tableId).trim();
  if (out.pace.opDelayMax < out.pace.opDelayMin) out.pace.opDelayMax = out.pace.opDelayMin;
  if (out.pace.restMax < out.pace.restMin) out.pace.restMax = out.pace.restMin;
  if (out.replyDelay.max < out.replyDelay.min) out.replyDelay.max = out.replyDelay.min;
  if (out.inboxCheck.max < out.inboxCheck.min) out.inboxCheck.max = out.inboxCheck.min;
  if (out.novice.enabled) {
    out.mode = "screen_only";
    if (out.workHours.start === out.workHours.end) out.workHours = { ...NOVICE_HOURS };
  }
  return out;
}
function chatAi(settings) {
  const c = settings.ai.chat;
  return c.baseUrl && c.model ? c : settings.ai.screen;
}
const aiReady = (cfg) => !!(cfg && cfg.baseUrl && cfg.model);
const aiUsable = (cfg) => aiReady(cfg) && !!(cfg.apiKey || isLocalUrl(cfg.baseUrl));
const feishuReady = (f) => !!(f && f.appId && f.appSecret && f.appToken && f.tableId);
function configProblem(settings) {
  const enabled = settings.positions.filter((p) => p.enabled);
  if (!enabled.length) return "需求被停用了，请在设置页「更多设置 → 找人方式」里打开";
  if (aiUsable(settings.ai.screen)) {
    if (!enabled.some((p) => p.prompt)) return "请先在设置页填写「你想找谁、想说什么」";
    return "";
  }
  if (!enabled.some((p) => p.keywords.length)) {
    const lack = aiReady(settings.ai.screen) ? "还没填 AI 密钥" : "还没填好 AI 的接口地址或模型名";
    return `${lack}。请在设置页「AI 帮手」里填好，或者在「更多设置 → 找人方式」里自己写几个搜索词`;
  }
  return "";
}
export {
  AI_PRESETS,
  DAILY_MAX,
  DEFAULT_HANDOFF_RULES,
  DEFAULT_SETTINGS,
  EXAMPLE_POSITION,
  MODES,
  aiReady,
  aiUsable,
  chatAi,
  clip,
  configProblem,
  feishuReady,
  isLocalUrl,
  newPosition,
  normTime,
  normalizePosition,
  normalizeSettings,
  novicePreset,
  pad,
  parseFeishuBaseUrl,
  presetOf,
  randInt,
  safeFolder,
  sleep,
  splitList,
  today,
  uid
};
