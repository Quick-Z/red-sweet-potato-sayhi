const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return h * 60 + m;
};
function inWorkHours(date, wh) {
  const s = toMin(wh.start), e = toMin(wh.end), n = date.getHours() * 60 + date.getMinutes();
  if (s === e) return true;
  return s < e ? n >= s && n < e : n >= s || n < e;
}
function nextWorkStart(date, wh) {
  if (inWorkHours(date, wh)) return date;
  const s = toMin(wh.start);
  const d = new Date(date);
  d.setSeconds(0, 0);
  d.setHours(Math.floor(s / 60), s % 60);
  if (d <= date) d.setDate(d.getDate() + 1);
  return d;
}
const LIMIT_KEY = { search: "searchPerDay", profile: "profilePerDay", note: "notePerDay", greet: "greetPerDay", reply: "replyPerDay", like: "likePerDay", comment: "commentPerDay" };
function quotaLeft(kind, counters, settings) {
  const limit = settings.limits[LIMIT_KEY[kind]];
  return Math.max(0, limit - (counters && counters[kind] || 0));
}
const LIKE_FAIL_STOP = 2;
const needsLike = (cand) => !!cand && !cand.like;
function likePick(all, { posIds } = {}) {
  return all.filter((c) => c && c.status === "qualified" && (!posIds || posIds.has(c.positionId)) && needsLike(c) && !c.greetedAt && !c.chatUrl && !c.handledAt).sort((a, b) => (b.screen && b.screen.score || 0) - (a.screen && a.screen.score || 0))[0] || null;
}
function likeTarget(cand) {
  const src = cand && cand.source;
  if (src && src.noteId && !(cand.sourceNote && cand.sourceNote.gone)) {
    return { noteId: src.noteId, token: src.noteToken || "", title: src.noteTitle || "", from: "source" };
  }
  const n = (cand && cand.profile && cand.profile.notes || []).find((x) => x && x.id && !x.sticky);
  return n ? { noteId: n.id, token: n.token || "", title: n.title || "", from: "profile" } : null;
}
const COMMENT_FAIL_STOP = 1;
const COMMENT_GAP_MIN = [60, 150];
const COMMENT_MAX_AGE_DAYS = 30;
const COMMENT_LOOK_TIMES = 3;
const COMMENT_REPLIES = true;
const DAY_MS = 864e5;
function canComment(c, now = Date.now()) {
  return !!(c && !c.comment && !c.greetedAt && !c.chatUrl && !c.handledAt && c.source && c.source.noteId && c.sourceNote && !c.sourceNote.gone && !c.sourceNote.failed && String(c.sourceNote.desc || "").trim().length >= 5 && c.sourceNote.time && now - c.sourceNote.time <= COMMENT_MAX_AGE_DAYS * DAY_MS && c.screen && c.screen.stage === "profile" && ["yes", "maybe"].includes(c.screen.fit) && !(c.screen.reasons || []).some((r) => /无法解析/.test(r)));
}
function commentPick(all, { posIds, now = Date.now(), statuses = ["qualified", "maybe"] } = {}) {
  const ok = (c) => c && statuses.includes(c.status) && (!posIds || posIds.has(c.positionId)) && canComment(c, now);
  const rank = (c) => c.status === "qualified" ? 0 : 1;
  return all.filter(ok).sort((a, b) => rank(a) - rank(b) || b.sourceNote.time - a.sourceNote.time || (b.screen && b.screen.score || 0) - (a.screen && a.screen.score || 0))[0] || null;
}
const WARM_MIN_INTERACTIONS = 2;
const WARM_WAIT_MS = DAY_MS;
const NOTICE_EVERY_MIN = 30;
const NOTICE_TRACK_DAYS = 14;
const COMMENT_SENT = ["sent", "unknown", "sending"];
const commentSent = (c) => !!(c && c.comment && COMMENT_SENT.includes(c.comment.state));
const interactionCount = (c) => (c && c.interactions || []).length;
function dmGate(c, { commentLine = false, now = Date.now() } = {}) {
  if (c.warm && !c.warm.dm) return "no";
  if (!commentLine) return "go";
  if (c.warm) return "go";
  if (!c.comment) return canComment(c, now) ? "comment" : "go";
  if (!commentSent(c)) return "go";
  return "wait";
}
function warmDue(c, now = Date.now()) {
  if (!commentSent(c) || !["qualified", "maybe"].includes(c.status)) return false;
  const n = interactionCount(c);
  if (c.warm) return !c.warm.dm && n >= WARM_MIN_INTERACTIONS && n > (c.warm.n || 0);
  if (n >= WARM_MIN_INTERACTIONS) return true;
  return c.status === "qualified" && now - (c.comment.at || 0) >= WARM_WAIT_MS;
}
const NOTICE_KIND = {
  "comment/comment": "回复了我们的评论",
  "comment/item": "评论了我们的帖子",
  "liked/comment": "赞了我们的评论",
  "liked/item": "赞了我们的帖子",
  "faved/item": "收藏了我们的帖子",
  "follow/you": "关注了我们"
};
const noticeKind = (type) => NOTICE_KIND[type] || (/^mention/.test(type) ? "提到了我们" : "和我们互动了");
function likeResponses(c, notices) {
  const l = c && c.like;
  if (!l || !["liked", "already"].includes(l.state)) return [];
  const seen = new Set((c && c.likeResponses || []).map((x) => x.id));
  const since = (l.at || 0) - 6e4;
  return (notices || []).filter((m) => m && m.userId === c.userId && m.id && !seen.has(m.id) && (m.time || 0) * 1e3 >= since).map((m) => ({ id: m.id, kind: noticeKind(m.type), type: m.type, at: (m.time || 0) * 1e3, text: m.text || "", noteId: m.noteId || "" }));
}
function canManualSend(messages = []) {
  const ms = messages || [];
  if (!ms.some((m) => m && m.direction === "in")) {
    return { ok: false, why: "他还没回复过你。小红书规定对方回复之前只能发 1 条，开场白已经发过了，不能再发" };
  }
  return { ok: true, why: "" };
}
function newInteractions(c, notices) {
  if (!commentSent(c)) return [];
  const seen = new Set((c && c.interactions || []).map((x) => x.id));
  const since = (c.comment.at || 0) - 6e4;
  return (notices || []).filter((m) => m && m.userId === c.userId && m.id && !seen.has(m.id) && (m.time || 0) * 1e3 >= since).map((m) => ({ id: m.id, kind: noticeKind(m.type), type: m.type, at: (m.time || 0) * 1e3, text: m.text || "", noteId: m.noteId || "" }));
}
const countNum = (v) => {
  const m = String(v ?? "").match(/([\d.]+)\s*(万|w)?/i);
  return m ? Number(m[1]) * (m[2] ? 1e4 : 1) : 0;
};
const REPLY_SKIP = /征婚|找对象|对象|交友|脱单|相亲|接单|承接|报价|代做|代画|合作|加盟|私我|私信|联系|微信|vx|wx|v信|招聘|招人|求职|内推|兼职|广告|互关|互粉|关注我/i;
function replyOptions(comments, { me = "", avoid = new Set(), now = Date.now() } = {}) {
  const words = (s) => [...String(s || "").replace(/\[[^\[\]\s]{1,8}R?\]/g, "").replace(/\s+/g, "")].length;
  return (comments || []).filter((c) => c && c.id && c.inDom && c.userId && c.userId !== me && !avoid.has(c.userId) && words(c.content) >= 6 && !REPLY_SKIP.test(c.content) && !CONTACT_PATTERNS.some(([re]) => re.test(c.content)) && (c.subCount || 0) <= 5 && !(c.subs || []).some((x) => x.userId === me) && (!c.createTime || now - c.createTime <= COMMENT_MAX_AGE_DAYS * DAY_MS)).sort((a, b) => countNum(b.likeCount) - countNum(a.likeCount) || (b.createTime || 0) - (a.createTime || 0)).slice(0, 8);
}
const LENGTH = {
  opener: { min: 1, max: 150 },
  reply: { min: 1, max: 300 },
  comment: { min: 12, max: 60 }
};
const RISK_INVISIBLE = /[\p{Cf}\p{M}\p{Cc}]+/gu;
const RISK_FILLER = /[\u115f\u1160\u2800\u3164\uffa0]+/g;
const TRAD_SIMP = Object.fromEntries("為为 這这 個个 們们 來来 說说 話话 時时 間间 見见 點点 現现 開开 會会 學学 對对 後后 麼么 樣样 還还 進进 過过 題题 電电 郵邮 網网 鏈链 結结 掃扫 碼码 號号 聯联 繫系 訊讯 線线 頁页 關关 眾众 專专 業业 務务 員员 資资 詢询 應应 歷历 簡简 試试 談谈 預预 約约 該该 華华 車车 門门 長长 問问 歡欢 迎迎 謝谢 請请 讓让 覺觉 認认 識识 聽听 讀读 寫写 買买 賣卖 價价 錢钱 費费 單单 據据 發发 給给 帶带 幫帮 隱隐 與与 於于 從从 內内 兩两 團团 隊队 產产 質质 實实 經经 驗验 條条 崗岗 職职 選选 薦荐 徵征 誠诚 絡络 係系 適适 兒儿 幾几 許许 無无 萬万 億亿 塊块 優优 詳详 細细 帳帐 賬账 戶户 註注 冊册 刪删 傳传 輸输 錄录 視视 頻频 複复 製制 闆板 週周 準准 興兴 頭头 魚鱼 鹹咸 紅红 書书 衛卫 綠绿 軟软 灣湾 維维".split(" ").map((x) => [x[0], x[1]]));
const RISK_NEAR = { 嶶: "微", 薇: "微", 威: "微", 徽: "微", 未: "微", 维: "微", 位: "微" };
const NEAR_GUARD = {
  位: "岗职单学车房座床铺摊各本该此首部一二三四五六七八九十几两",
  维: "三二多思纤高"
};
function foldRiskChars(text) {
  let out = String(text ?? "").replace(/[\u4e00-\u9fff]/g, (c) => TRAD_SIMP[c] || c);
  for (const [from, to] of Object.entries(RISK_NEAR)) {
    const guard = NEAR_GUARD[from];
    out = guard ? out.replace(new RegExp(`(^|[^${guard}])${from}`, "g"), `$1${to}`) : out.split(from).join(to);
  }
  return out;
}
function normalizeRiskText(text) {
  const t = String(text ?? "").normalize("NFKC").toLowerCase().replace(RISK_INVISIBLE, "").replace(RISK_FILLER, "");
  return foldRiskChars(t);
}
function compactRiskText(text) {
  return normalizeRiskText(text).replace(/[\s\p{P}\p{S}_]+/gu, "");
}
const CONTACT_PATTERNS = [
  [/微信|微讯|v信|v讯|vx|wx|weixin|wechat|绿泡泡|加泡泡|卫星|绿色软件|加v|加个v|留个?v(?![a-z])|加微|v我|\+v|＋v/i, "提到了微信"],
  [/^\s*v\s*$/i, "提到了微信"],
  [/[：:]\s*v[a-z0-9_-]{4,}|v[：:=\s]+[a-z0-9_-]{4,}|^v[a-z0-9_-]{5,}$|v(?:号|信号|是|为)[a-z0-9_-]{4,}/i, "疑似微信号"],
  [/微[a-z0-9_-]{4,}/i, "疑似微信号"],
  [/二维码|扫码|公众号|小程序|钉钉|飞书|抖音|快手|闲鱼|咸鱼|小红书号|红书号|红薯号|淘宝|拼多多|京东|知乎|豆瓣|b站|哔哩|微博|whatsapp|telegram|instagram|facebook|twitter|tiktok|reddit|\b(?:ins|ig|fb|tg|discord|skype)\b/i, "引导到站外或提到其他平台"],
  [/我们网站|我的网站|公司网站|看网站|看看网站|打开网站|去网站|进网站|上网站|访问网站|逛逛网站|登录网站|网站(上有|里有|里|上|链接|地址|发你|了解|看看|访问|逛|下单|购买|付款|支付|咨询|沟通|详聊|聊|注册|登录)|独立站(发你|链接|地址|下单|购买|咨询)|发个?链接|看链接|打开链接|点链接|链接发你|链接给我|链接在|主页链接|后台截图|看后台|后台数据|中转页|追踪参数|落地页/i, "提到站外网站或导流"],
  [/加我|加个好友|加好友|私聊我|私我|私信我|私讯我|戳我|滴滴我|dd我|点我头像|点头像|点开头像|看我头像|我头像|看主页|主页有|我主页|主页看|主页链接/i, "让对方加好友或私下联系"],
  [/联系方式|留个联系|怎么联系|联系我|联系他/i, "提到了联系方式"],
  [/电话|手机号|手机号码|致电|call\s*me|📞|☎/i, "提到了电话"],
  [/qq|扣扣|企鹅号|企鹅[a-z0-9_-]{4,}/i, "提到了 QQ"],
  [/邮箱|e-?mail|@[a-z0-9-]+\.[a-z]{2,}/i, "提到了邮箱"],
  [/https?:|www\.|\.(com|cn|net|org|top|cc|io|me|vip)\b|[a-z0-9-]+\s*(?:点|dot)\s*(?:com|cn|net|org|top|cc|io|me|vip)\b/i, "包含链接"],
  [/加群|拉群|进群|拉你进|粉丝群|群聊|群号/i, "拉群"],
  [/兼职|日结|赚钱|返现|返利|佣金|刷单|免费领|加盟|代理|优惠券|副业|躺赚|日入|月入|私域|引流/i, "营销或诱导用语"],
  [/求关注|互粉|互关|点赞关注/i, "求关注、求互动"],
  [/贷款|借钱|博彩|赌博/i, "金融或违法违规用语"]
];
const MANDATORY_PATTERNS = [
  [/\d+(?:\.\d+)?\s*(?:元|块)|[一二两三四五六七八九十百千万]+\s*元|[一二两三四五六七八九十]+\s*块钱|包邮|特价|秒杀|最低价|全网最低|拍一送一|买一送一|原价|现在只要|只要\s*\d+/i, "价格诱导"],
  [/免费送|免费拿|白送/i, "价格诱导"],
  [/100%|百分(?:之)?百|绝对|最好|最佳|最强|第一(?!次|时间|天|步|眼|感觉|阶段|轮|印象)|顶级|顶尖|唯一|独家|国家级|世界级|史上最/i, "绝对化或极限词"]
];
const TOKEN_STOP = new Set(["http", "https", "www", "com", "cn", "net", "org", "vx", "wx", "qq", "v", "wechat", "weixin", "email", "mail", "tel", "phone"]);
function contactTokens(text) {
  const raw = normalizeRiskText(text);
  const compact = compactRiskText(text);
  const out = new Set();
  const add = (v) => {
    const x = String(v || "").replace(/^[\s:：=\-号是为]+|[\s:：=\-号是为]+$/g, "");
    if (x.length >= 4 && x.length <= 40 && /[a-z0-9]/i.test(x) && !TOKEN_STOP.has(x.toLowerCase())) out.add(x);
  };
  const re = /(?:微信|微讯|v信|v讯|vx|wx|weixin|wechat|绿泡泡|加泡泡|卫星|绿色软件|qq|扣扣|企鹅号?|微|v号|v信号|手机号?|电话|邮箱|e-?mail)\s*(?:号|是|为)?\s*[：:=\-]?\s*([a-z0-9][a-z0-9_.-]{3,})/gi;
  for (const m of raw.matchAll(re)) add(m[1]);
  const re2 = /(?:微信|微讯|v信|v讯|vx|wx|weixin|wechat|绿泡泡|加泡泡|卫星|绿色软件|qq|扣扣|企鹅号?|微|v号|v信号|手机号?|电话|邮箱|email)(?:号|是|为)?([a-z0-9][a-z0-9_.-]{3,})/gi;
  for (const m of compact.matchAll(re2)) add(m[1]);
  const vre = /(?:加个?|\+|＋)\s*v\s*(?:号|信号|是|为)?\s*[：:=\-]?\s*([a-z0-9][a-z0-9_.-]{3,})|(?:^|[\s，。；、:：])(?:v|V)\s*(?:号|信号|是|为|：|:|=)\s*([a-z0-9][a-z0-9_.-]{3,})/gi;
  for (const m of raw.matchAll(vre)) add(m[1] || m[2]);
  const vspace = /(?:^|[^\w])(?:v|V)\s+([a-z0-9][a-z0-9_.-]{3,})/gi;
  for (const m of raw.matchAll(vspace)) add(m[1]);
  const vre2 = /(?:加个?|\+|＋)v(?:号|信号|是|为)?([a-z0-9][a-z0-9_.-]{3,})|^v(?:号|信号|是|为)?([a-z0-9][a-z0-9_.-]{3,})/gi;
  for (const m of compact.matchAll(vre2)) add(m[1] || m[2]);
  return [...out];
}
const LONG_DIGITS = /\d(?:[\s\-.·_]*\d){6,}/;
const LONG_CN_DIGITS = /[零〇一二三四五六七八九壹贰叁肆伍陆柒捌玖幺两](?:[\s\-]*[零〇一二三四五六七八九壹贰叁肆伍陆柒捌玖幺两]){6,}/;
const COMMENT_PATTERNS = [
  [/招聘|诚聘|招人|在招|急招|招募|岗位|职位|入职|面试|简历|内推|薪资|工资|待遇|底薪|五险|猎头|\bhr\b|应聘|求职|工作机会|欢迎加入|offer/i, "提到了招聘"],
  [/私信|私聊|回关|关注我|来我主页|我主页|主页看/, "让对方私信、回关或看主页"],
  [/^\s*(你好|您好|hi|hello|hey|嗨|哈喽|哈啰)/i, "评论不打招呼"],
  [/[@#＠＃]/, "评论里不 @ 人、不加话题"],
  [/[\[\]]/, "评论里不用表情码和方括号"],
  [/[\r\n]/, "评论里不换行"],
  [/我(也)?是(一名|一个|个)?[\u4e00-\u9fa5a-z]{0,6}(师|生|员|hr)|我们(公司|团队|工作室|店|这边)|本人(是|在)|作为(一名|一个)|我(之前|以前|当年|曾经)(也)?(在|做|干|学)/i, "像是在说自己的身份或经历（不能编造）"],
  [/我[^，。！？,.!?\s]{0,6}(做过|干过|学过|待过|遇到过|踩过|装过|用过|住过|改过)|我也(是|在)(做|学|干)|我(家|司)|咱(们)?(公司|团队|这边)|同为|作为同行/, "像是在说自己的身份或经历（不能编造）"],
  [/缺人|正缺|在找[^，。！？]{0,6}(伙伴|设计师|人|同事)|跳槽|换工作|换个城市|发展机会|合作机会|聊聊合作|加入我们|来我们|看看我们/, "提到了招聘"],
  [/^(学到了|感谢分享|谢谢分享|太棒了|码住|蹲|mark|好看|赞|厉害)[!！。~～\s]*$/i, "空洞跟风"]
];
function similarity(a, b) {
  const grams = (s) => {
    const t = [...String(s ?? "").replace(/[\s\p{P}\p{S}]/gu, "")];
    const g = new Set();
    for (let i = 0; i < t.length - 1; i++) g.add(t[i] + t[i + 1]);
    return g;
  };
  const x = grams(a), y = grams(b);
  if (!x.size || !y.size) return String(a).trim() === String(b).trim() ? 1 : 0;
  let both = 0;
  for (const g of x) if (y.has(g)) both++;
  return both / (x.size + y.size - both);
}
const RECRUIT_HINT = /招聘|招(?!呼|待|式|数|牌|标|架|惹|灾|财|股|摇|手)|诚聘|缺人|正缺|跳槽|换工作|加入我们|岗位|职位|入职|面试|简历|内推|薪资|工资|待遇|底薪|五险|猎头|\bhr\b|应聘|求职|工作机会|欢迎加入|offer/i;
function redlineHits(text) {
  const t = String(text ?? "");
  const compact = compactRiskText(t);
  const out = [];
  const seen = new Set();
  for (const [re, why] of CONTACT_PATTERNS) {
    const m = t.match(re) || compact.match(re);
    if (m && !seen.has(why)) {
      seen.add(why);
      out.push({ why, word: m[0].trim() });
    }
  }
  const rm = t.match(RECRUIT_HINT) || compact.match(RECRUIT_HINT);
  if (rm && !seen.has("提到招聘")) out.push({ why: "提到招聘", word: rm[0].trim() });
  return out;
}
function checkOutbound(text, { kind = "reply", bannedWords = [], recent = [], others = [], recruitGuard = true } = {}) {
  const problems = [];
  const t = String(text ?? "").trim();
  const norm = normalizeRiskText(t);
  const compact = compactRiskText(t);
  const len = [...t].length;
  const lim = LENGTH[kind] || LENGTH.reply;
  if (!t) problems.push("内容为空");
  else if (len < lim.min) problems.push(`太短（${len} 字，至少 ${lim.min} 字）`);
  if (len > lim.max) problems.push(`太长（${len} 字，最多 ${lim.max} 字）`);
  const hit = (re, why) => {
    const m = t.match(re) || compact.match(re);
    if (m) problems.push(`${why}（「${m[0].trim()}」）`);
  };
  for (const [re, why] of CONTACT_PATTERNS) hit(re, why);
  for (const [re, why] of MANDATORY_PATTERNS) hit(re, why);
  if (recruitGuard && kind !== "comment") {
    const rm = t.match(RECRUIT_HINT) || compact.match(RECRUIT_HINT);
    if (rm) problems.push(`提到招聘，需要你确认（「${rm[0].trim()}」）`);
  }
  if (LONG_DIGITS.test(t) || LONG_DIGITS.test(compact) || LONG_CN_DIGITS.test(t) || LONG_CN_DIGITS.test(compact)) problems.push("包含 7 位以上的连续数字");
  for (const w of bannedWords) {
    const word = normalizeRiskText(w);
    const packed = compactRiskText(w);
    if (word && (norm.includes(word) || (packed && compact.includes(packed)))) problems.push(`包含禁用词「${w}」`);
  }
  if (kind === "comment") {
    for (const [re, why] of COMMENT_PATTERNS) hit(re, why);
    if (recent.some((x) => similarity(t, x) > 0.5)) problems.push("和最近写过的评论太像");
    if (others.some((x) => similarity(t, x) > 0.5)) problems.push("和这篇帖子下已有的评论太像");
  }
  return { ok: problems.length === 0, problems: [...new Set(problems)] };
}
const COMMITTED_SEND_STATES = ["sending", "sent", "unknown"];
function canSendOpener(candidate, messages) {
  if (!candidate) return { ok: false, why: "候选人不存在" };
  if (candidate.greetedAt) return { ok: false, why: "已经打过招呼" };
  const mine = messages.filter((m) => m.userId === candidate.userId);
  if (mine.some((m) => m.direction === "in")) return { ok: false, why: "对方已经发过消息，不再是开场白" };
  if (mine.some((m) => m.direction === "out" && COMMITTED_SEND_STATES.includes(m.sendState))) {
    return { ok: false, why: "已经有一条发出（或结果不确定）的消息" };
  }
  return { ok: true };
}
export {
  COMMENT_FAIL_STOP,
  COMMENT_GAP_MIN,
  COMMENT_LOOK_TIMES,
  COMMENT_MAX_AGE_DAYS,
  COMMENT_REPLIES,
  COMMITTED_SEND_STATES,
  LENGTH,
  LIKE_FAIL_STOP,
  NOTICE_EVERY_MIN,
  NOTICE_TRACK_DAYS,
  WARM_MIN_INTERACTIONS,
  WARM_WAIT_MS,
  canComment,
  canManualSend,
  canSendOpener,
  checkOutbound,
  contactTokens,
  commentPick,
  commentSent,
  dmGate,
  inWorkHours,
  interactionCount,
  likePick,
  likeResponses,
  likeTarget,
  needsLike,
  newInteractions,
  nextWorkStart,
  noticeKind,
  quotaLeft,
  redlineHits,
  replyOptions,
  similarity,
  warmDue
};
