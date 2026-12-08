function pageProbe() {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  const s = window.__INITIAL_STATE__;
  const u = s && s.user;
  const info = u ? un(u.userInfo) : null;
  return {
    url: location.href,
    hasState: !!s,
    loggedIn: u ? un(u.loggedIn) === true : null,
    me: info && (info.user_id || info.userId) ? { userId: info.user_id || info.userId, nickname: info.nickname || "", redId: info.red_id || info.redId || "" } : null
  };
}
function pageDetectBlock(deep) {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  const href = location.href;
  if (/captcha|\/website-login\/verify|\/verify\b|\/sec\//i.test(href)) return { kind: "verify", reason: "小红书跳转到了安全验证页面" };
  if (/\/website-login\/error/i.test(href)) return { kind: "limit", reason: "小红书显示访问异常页面" };
  if (/\/login\b|\/website-login\//i.test(location.pathname)) return { kind: "login", reason: "小红书跳转到了登录页面，登录可能失效了" };
  const visible = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) !== 0;
  };
  const captcha = ["#red-captcha", '[class*="red-captcha"]', '[class*="captcha"]', '[id*="captcha"]', 'iframe[src*="captcha"]', 'iframe[src*="verify"]'].join(", ");
  if ([...document.querySelectorAll(captcha)].some(visible)) return { kind: "verify", reason: "小红书弹出了验证码" };
  const s = window.__INITIAL_STATE__;
  if (s && s.user && un(s.user.loggedIn) === false) return { kind: "login", reason: "小红书登录已失效" };
  const loginModal = [...document.querySelectorAll('.login-container, .login-modal, [class*="login-container"]')].some(visible);
  if (loginModal) return { kind: "login", reason: "小红书弹出了登录框，登录可能失效了" };
  const popups = [...document.querySelectorAll('[class*="toast"], [class*="Toast"], [class*="modal"], [class*="dialog"], [class*="verify"], [class*="notice"]')].filter(visible).map((e) => (e.innerText || "").trim()).filter((t) => t && t.length < 300).join("\n").slice(0, 3e3);
  const VERIFY = /安全验证|请完成验证|拖动滑块|向右滑动|滑动验证|点击完成验证|人机验证/;
  const LIMIT = /操作频繁|访问频繁|请求频繁|频繁操作|频次异常|操作太快|请稍后再试|稍后再试|账号异常|账号存在异常|违反社区|功能受限|被限制|安全限制|访问链接异常|禁言|暂时无法进行|无法评论|评论失败/;
  if (VERIFY.test(popups)) return { kind: "verify", reason: "小红书要求安全验证：" + popups.match(VERIFY)[0] };
  if (LIMIT.test(popups)) return { kind: "limit", reason: "小红书提示：" + popups.match(LIMIT)[0] };
  if (deep) {
    const text = (document.body && document.body.innerText || "").slice(0, 3e3);
    if (VERIFY.test(text)) return { kind: "verify", reason: "小红书要求安全验证：" + text.match(VERIFY)[0] };
    if (LIMIT.test(text)) return { kind: "limit", reason: "小红书提示：" + text.match(LIMIT)[0] };
  }
  return null;
}
function pageSearchState(keyword) {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  const s = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.search;
  if (!s) return { notReady: true };
  const feeds = un(s.feeds) || [];
  const ctx = un(s.searchContext) || {};
  const active = un(s.activeFilters) || [];
  const kw = ctx.keyword || un(s.searchValue) || "";
  const norm = (x) => String(x || "").replace(/\s+/g, " ").trim();
  if (!feeds.length || keyword && norm(kw) !== norm(keyword)) return { notReady: true, count: feeds.length, keyword: kw };
  return {
    ready: true,
    state: un(s.state) || "",
    keyword: kw,
    searchId: ctx.searchId || "",
    page: ctx.page || 0,
    count: feeds.length,
    sortedNewest: active[0] === 1,
    hasMore: un(s.hasMore) !== false
  };
}
async function pageSearchSortNewest() {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  const st = () => window.__INITIAL_STATE__.search;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const active = () => (un(st().activeFilters) || [])[0] === 1;
  if (active()) return { ok: true, already: true };
  const before = (un(st().searchContext) || {}).searchId;
  const filter = document.querySelector(".filter");
  const hover = (on) => {
    if (!filter) return;
    const types = on ? ["pointerover", "pointerenter", "mouseover", "mouseenter"] : ["pointerout", "pointerleave", "mouseout", "mouseleave"];
    for (const t of types) filter.dispatchEvent(new MouseEvent(t, { bubbles: t.endsWith("over") || t.endsWith("out") }));
  };
  let panel = document.querySelector(".filter-panel");
  if (!panel) {
    hover(true);
    const until = Date.now() + 4e3;
    while (!panel && Date.now() < until) {
      await sleep(200);
      panel = document.querySelector(".filter-panel");
    }
  }
  if (!panel) return { ok: false, reason: "没找到筛选面板" };
  const leaf = [...panel.querySelectorAll("*")].find((e) => e.childElementCount === 0 && e.textContent.trim() === "最新");
  if (!leaf) {
    hover(false);
    return { ok: false, reason: "筛选面板里没有「最新」" };
  }
  (leaf.closest(".tags") || leaf).click();
  await sleep(300);
  hover(false);
  const end = Date.now() + 15e3;
  while (Date.now() < end) {
    await sleep(300);
    const ctx = un(st().searchContext) || {};
    if (active() && ctx.searchId !== before && (un(st().feeds) || []).length) return { ok: true };
  }
  return { ok: active(), reason: "等待重新搜索超时" };
}
async function pageSearchScroll(times) {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  const s = window.__INITIAL_STATE__.search;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const count = () => (un(s.feeds) || []).length;
  let loaded = 0;
  for (let i = 0; i < times; i++) {
    if (un(s.hasMore) === false) break;
    const before = count();
    window.scrollBy(0, Math.max(1500, window.innerHeight * 2));
    const end = Date.now() + 6e3;
    while (Date.now() < end && count() === before) await sleep(400);
    if (count() === before) break;
    loaded++;
    await sleep(800 + Math.random() * 1500);
  }
  return { count: count(), loaded, hasMore: un(s.hasMore) !== false };
}
function pageReadSearchNotes() {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  const s = window.__INITIAL_STATE__.search;
  const feeds = un(s.feeds) || [];
  const out = [];
  for (const f of feeds) {
    if (!f || f.modelType !== "note" || !f.noteCard) continue;
    const nc = f.noteCard, u = nc.user || {};
    if (!u.userId) continue;
    const t = (nc.cornerTagInfo || []).find((x) => x.type === "publish_time");
    out.push({
      noteId: f.id,
      noteToken: f.xsecToken || "",
      title: nc.displayTitle || "",
      type: nc.type || "",
      timeText: t ? t.text : "",
      likes: nc.interactInfo ? nc.interactInfo.likedCount : "",
      userId: u.userId,
      nickname: u.nickname || u.nickName || "",
      userToken: u.xsecToken || "",
      avatar: u.avatar || ""
    });
  }
  return out;
}
function pageReadProfile(userId) {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  if (!location.pathname.includes("/user/profile/" + userId)) return { ok: false, notReady: true, reason: "页面还不是这个人的主页" };
  const s = window.__INITIAL_STATE__;
  const u = s && s.user;
  if (!u) return { ok: false, notReady: true };
  const d = un(u.userPageData) || {};
  const text = (document.body && document.body.innerText || "").slice(0, 1500);
  if (d.result && d.result.success === false) return { ok: false, gone: true, reason: d.result.message || "主页不可用" };
  if (/用户不存在|账号已注销|该账号已被封禁|账号违规|已被限制访问/.test(text) && !(d.basicInfo && d.basicInfo.nickname)) {
    return { ok: false, gone: true, reason: (text.match(/用户不存在|账号已注销|该账号已被封禁|账号违规|已被限制访问/) || [""])[0] };
  }
  const b = d.basicInfo;
  if (!b || !b.nickname) return { ok: false, notReady: true };
  const inter = {};
  for (const x of d.interactions || []) inter[x.type] = x.count;
  const notesArr = (un(u.notes) || [])[0] || [];
  const posted = Number(d.posted) || 0;
  const tags = [...document.querySelectorAll(".user-tags .tag-item")].map((e) => (e.innerText || "").trim()).filter(Boolean);
  return {
    ok: true,
    notesPending: posted > 0 && notesArr.length === 0,
    profile: {
      nickname: b.nickname,
      avatar: b.images || b.imageb || "",
      redId: b.redId || "",
      gender: b.gender,
      ipLocation: b.ipLocation || "",
      desc: b.desc || "",
      follows: inter.follows ?? null,
      fans: inter.fans ?? null,
      interaction: inter.interaction ?? null,
      posted,
      tags,
      fstatus: d.extraInfo && d.extraInfo.fstatus || "",
      notes: notesArr.slice(0, 15).map((n) => {
        const nc = n.noteCard || {};
        return {
          id: n.id || nc.noteId || "",
          token: n.xsecToken || nc.xsecToken || "",
          title: nc.displayTitle || "",
          type: nc.type || "",
          likes: nc.interactInfo ? nc.interactInfo.likedCount : "",
          sticky: !!(nc.interactInfo && nc.interactInfo.sticky)
        };
      })
    }
  };
}
function pageReadChatList() {
  const nodes = [...document.querySelectorAll(".xhs-im-conv-item")];
  if (!nodes.length) {
    const text = document.body && document.body.innerText || "";
    if (/还没有.*消息|暂无.*会话|开始聊天|快去和/.test(text)) return { ok: true, items: [] };
    return { notReady: true };
  }
  const items = nodes.map((el) => {
    const q = (sel) => (el.querySelector(sel) || {}).innerText || "";
    const ava = el.querySelector("img.xhs-im-conv-item__avatar");
    return {
      userId: el.getAttribute("data-conv-id") || "",
      kind: el.getAttribute("data-conv-kind") || "",
      avatar: ava && (ava.currentSrc || ava.src) || "",
      name: q(".xhs-im-conv-item__name").trim(),
      summary: q(".xhs-im-conv-item__summary-text").trim(),
      timeText: q(".xhs-im-conv-item__time").trim(),
      unread: q(".xhs-im-conv-item__bottom-right").trim()
    };
  }).filter((x) => x.userId);
  return { ok: true, items };
}
function pageReadChat(userId) {
  if (!location.pathname.includes("/chat")) return { notReady: true, reason: "还不是私信页" };
  const active = document.querySelector(".xhs-im-conv-item--active");
  const activeId = active ? active.getAttribute("data-conv-id") : "";
  if (userId && activeId && activeId !== userId) return { notReady: true, reason: "还不是这个人的会话" };
  if (userId && !activeId && new URLSearchParams(location.search).get("openUid") !== userId) return { notReady: true, reason: "确认不了是这个人的会话" };
  const list = document.querySelector(".xhs-im-msg-list");
  if (!list) return { notReady: true, reason: "消息列表还没出来" };
  const PLACEHOLDER = { image: "[图片]", video: "[视频]", sticker: "[表情]", note: "[笔记]", voice: "[语音]", card: "[卡片]" };
  const readItem = (el) => {
    const type = el.getAttribute("data-content-type") || "";
    const me = !!(el.querySelector(".chat-item__bubble--me") || el.querySelector(".chat-item__content--right"));
    const base = { remoteId: el.getAttribute("data-message-id") || "", direction: me ? "out" : "in" };
    const textEl = el.querySelector(".xhs-im-bubble__text");
    const text = (textEl && textEl.innerText || "").trim();
    if (text) return { ...base, text };
    if (textEl) {
      const alts = [...textEl.querySelectorAll("img")].map((i) => (i.alt || "").trim()).filter(Boolean).join("");
      return alts ? { ...base, text: alts } : { ...base, text: "[表情]", ctype: "sticker" };
    }
    const bubble = el.querySelector(".chat-item__bubble");
    const cls = bubble && bubble.className || "";
    const imgs = [...el.querySelectorAll("img.xhs-im-bubble__image, .chat-item__bubble img")].filter((i) => !i.classList.contains("chat-item__avatar-img")).map((i) => i.currentSrc || i.src || "").filter((u) => /^https:\/\//.test(u));
    const image = { ...base, text: PLACEHOLDER.image, ctype: "image", images: imgs.slice(0, 4) };
    if (type === "2" || /bubble--image/.test(cls)) return image;
    const kind = /video/.test(cls) ? "video" : /sticker|emoji|emotion|face/.test(cls) ? "sticker" : /note/.test(cls) ? "note" : /voice|audio/.test(cls) ? "voice" : /card|share|link/.test(cls) ? "card" : "";
    const inner = (bubble && bubble.innerText || "").trim().replace(/\s+/g, " ").slice(0, 200);
    if (kind) return { ...base, text: inner ? `${PLACEHOLDER[kind]} ${inner}` : PLACEHOLDER[kind], ctype: kind };
    if (imgs.length) return image;
    return inner ? { ...base, text: inner, ctype: "other" } : { ...base, text: "[消息]", ctype: "other" };
  };
  const messages = [];
  for (const el of list.querySelectorAll(".chat-item")) {
    if ((el.getAttribute("data-content-type") || "") === "4") continue;
    messages.push(readItem(el));
  }
  const norm = (x) => String(x || "").replace(/\[[^\[\]\s]{1,8}R\]/g, "").replace(/\s+/g, "");
  const summaryEl = active && active.querySelector(".xhs-im-conv-item__summary-text");
  const rawSummary = norm(summaryEl && summaryEl.innerText);
  const summary = rawSummary.replace(/(…|\.\.\.)$/, "");
  const cut = summary !== rawSummary;
  const allItems = [...list.querySelectorAll(".chat-item")];
  if (summary && !allItems.length) return { notReady: true, reason: "消息还在加载（列表是空的）" };
  const key = `${allItems.length}#${messages.map((m) => m.remoteId || m.text).join("|")}`;
  const now = Date.now();
  const snap = globalThis.__xhsChatSnap;
  if (!snap || snap.userId !== userId || snap.key !== key) {
    globalThis.__xhsChatSnap = { userId, key, since: now };
    return { notReady: true, reason: "消息还在加载" };
  }
  const eq = (x) => !!x && (x === summary || cut && !!summary && x.startsWith(summary));
  const lastMsg = messages[messages.length - 1];
  const lastText = lastMsg ? norm(lastMsg.text) : "";
  const lastAny = allItems.length ? norm(allItems[allItems.length - 1].innerText) : "";
  const placeholderMatched = /^\[[^\[\]]{1,6}\]/.test(summary) && !!lastMsg && !!lastMsg.ctype;
  const summaryMatched = !!activeId && (!summary || eq(lastText) || eq(lastAny) || placeholderMatched);
  const stableMs = now - snap.since;
  if (stableMs < (summaryMatched ? 600 : 3e3)) return { notReady: true, reason: "消息还在加载" };
  const bodyText = (list.innerText || "").slice(0, 3e3);
  const hint = (bodyText.match(/对方关注或回复你之前[^\n]*/) || [""])[0];
  const editor = document.querySelector('.xhs-im-input-bar-editor[contenteditable="true"], .xhs-im-input-bar-editor[contenteditable=true]');
  const headAva = document.querySelector("img.xhs-im-chat-window__header-avatar") || active && active.querySelector("img.xhs-im-conv-item__avatar");
  return {
    ok: true,
    ready: true,
    userId: activeId || userId,
    peerAvatar: activeId ? headAva && (headAva.currentSrc || headAva.src) || "" : "",
    messages,
    hint,
    canSend: !!editor,
    summaryMatched
  };
}
async function pageSendChat(text, userId) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const editor = document.querySelector('.xhs-im-input-bar-editor[contenteditable="true"], .xhs-im-input-bar-editor[contenteditable=true]');
  if (!editor) return { ok: false, uncertain: false, reason: "找不到私信输入框" };
  const needle = String(text || "").trim();
  if (!needle) return { ok: false, uncertain: false, reason: "要发送的内容是空的" };
  if (userId) {
    const active = document.querySelector(".xhs-im-conv-item--active");
    const activeId = active ? active.getAttribute("data-conv-id") : "";
    const openUid = new URLSearchParams(location.search).get("openUid");
    if (activeId ? activeId !== userId : openUid !== userId) return { ok: false, skip: true, reason: "当前打开的不是这个人的会话" };
  }
  if ((editor.innerText || "").trim()) return { ok: false, skip: true, reason: "输入框里有没发出去的字（可能是你在打字），不覆盖" };
  editor.focus();
  const sel = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(editor);
  sel.removeAllRanges();
  sel.addRange(range);
  document.execCommand("insertText", false, needle);
  await sleep(200);
  const typed = (editor.innerText || "").trim();
  if (!typed) return { ok: false, uncertain: false, reason: "文字没有写进输入框" };
  const beforeCount = document.querySelectorAll(".chat-item__bubble--me").length;
  for (const type of ["keydown", "keypress", "keyup"]) {
    const ev = new KeyboardEvent(type, { key: "Enter", code: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(ev, "keyCode", { get: () => 13 });
    Object.defineProperty(ev, "which", { get: () => 13 });
    editor.dispatchEvent(ev);
  }
  const norm = (s) => String(s || "").replace(/\s+/g, "");
  const end = Date.now() + 1e4;
  while (Date.now() < end) {
    await sleep(300);
    const bubbles = [...document.querySelectorAll(".chat-item__bubble--me")];
    const hit = bubbles.length > beforeCount && bubbles.some((b) => norm(b.innerText).includes(norm(needle)));
    if (hit) return { ok: true, sent: true };
    if (document.querySelector('.chat-item--failed, [class*="send-failed"]')) return { ok: false, uncertain: false, reason: "页面提示发送失败" };
  }
  return { ok: false, uncertain: true, reason: "按了回车，但页面上没有确认消息发出" };
}
function pageReadNote(noteId) {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  if (/\/404\b/.test(location.pathname)) return { ok: false, gone: true, reason: "帖子不存在" };
  const s = window.__INITIAL_STATE__;
  const map = s && s.note ? un(s.note.noteDetailMap) || {} : {};
  const entry = map[noteId];
  const n = entry && entry.note;
  if (n && n.noteId === noteId) {
    return {
      ok: true,
      note: {
        noteId,
        title: n.title || "",
        desc: n.desc || "",
        type: n.type || "",
        time: n.time || null,
        ipLocation: n.ipLocation || "",
        tags: (n.tagList || []).map((t) => t.name).filter(Boolean),
        userId: n.user && n.user.userId || ""
      }
    };
  }
  const text = (document.body && document.body.innerText || "").slice(0, 1500);
  const gone = text.match(/当前笔记暂时无法浏览|笔记不存在|内容已被删除|该内容因违规|仅作者可见|笔记已被删除/);
  if (gone) return { ok: false, gone: true, reason: gone[0] };
  return { ok: false, notReady: true };
}
async function pageLikeNote(noteId, userId) {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const read = () => {
    const s = window.__INITIAL_STATE__;
    const map = s && s.note ? un(s.note.noteDetailMap) || {} : {};
    const n2 = map[noteId] && map[noteId].note;
    return n2 && n2.noteId === noteId ? n2 : null;
  };
  const visible = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) !== 0;
  };
  const VERIFY = /安全验证|请完成验证|拖动滑块|向右滑动|滑动验证|点击完成验证|人机验证/;
  const LIMIT = /操作频繁|访问频繁|请求频繁|频繁操作|频次异常|操作太快|请稍后再试|稍后再试|账号异常|账号存在异常|违反社区|功能受限|被限制|安全限制|访问链接异常|禁言|暂时无法进行|无法评论|评论失败/;
  const blocked = () => {
    if (/captcha|\/website-login\//i.test(location.href)) return { kind: "verify", reason: "小红书跳转到了验证或登录页面" };
    if ([...document.querySelectorAll('#red-captcha, [class*="captcha"], iframe[src*="captcha"], iframe[src*="verify"]')].some(visible)) {
      return { kind: "verify", reason: "小红书弹出了验证码" };
    }
    const text = [...document.querySelectorAll('[class*="toast"], [class*="Toast"], [class*="modal"], [class*="dialog"], [class*="verify"], [class*="notice"]')].filter(visible).map((e) => (e.innerText || "").trim()).filter((t) => t && t.length < 300).join("\n");
    if (VERIFY.test(text)) return { kind: "verify", reason: "小红书要求安全验证：" + text.match(VERIFY)[0] };
    if (LIMIT.test(text)) return { kind: "limit", reason: "小红书提示：" + text.match(LIMIT)[0] };
    return null;
  };
  const n = read();
  if (!n) return { ok: false, clicked: false, reason: "帖子数据没出来，没点" };
  if (!String(location.pathname || "").includes(noteId)) return { ok: false, clicked: false, reason: "页面上显示的不是这篇帖子，没点" };
  const author = n.user && n.user.userId;
  if (userId && author && author !== userId) return { ok: false, clicked: false, reason: "这篇帖子不是他发的，没点" };
  const liked = n.interactInfo && n.interactInfo.liked;
  if (liked === true) return { ok: true, already: true, clicked: false };
  if (liked !== false) return { ok: false, clicked: false, reason: "读不到点赞状态，没点" };
  const btns = document.querySelectorAll(".interact-container .left .like-wrapper");
  if (btns.length !== 1) return { ok: false, clicked: false, reason: btns.length ? "页面上有不止一个点赞按钮，没点" : "找不到点赞按钮，没点" };
  (btns[0].querySelector(".like-lottie") || btns[0]).click();
  const end = Date.now() + 8e3;
  let likedAt = 0;
  while (Date.now() < end) {
    await sleep(400);
    const x = read();
    if (!likedAt && x && x.interactInfo && x.interactInfo.liked === true) likedAt = Date.now();
    const block = blocked();
    if (block) return likedAt ? { ok: true, clicked: true, block } : { ok: false, clicked: true, uncertain: true, block, reason: block.reason };
    if (likedAt && Date.now() - likedAt >= 1200) return { ok: true, clicked: true };
  }
  return likedAt ? { ok: true, clicked: true } : { ok: false, clicked: true, uncertain: true, reason: "点了，但 8 秒内没有确认到已赞" };
}
function pageReadNoteComments(noteId) {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  if (/\/404\b/.test(location.pathname)) return { ok: false, gone: true, reason: "帖子不存在" };
  const s = window.__INITIAL_STATE__;
  const map = s && s.note ? un(s.note.noteDetailMap) || {} : {};
  const entry = map[noteId];
  const n = entry && entry.note;
  if (!n || n.noteId !== noteId) {
    const text = (document.body && document.body.innerText || "").slice(0, 1500);
    const gone = text.match(/当前笔记暂时无法浏览|笔记不存在|内容已被删除|该内容因违规|仅作者可见|笔记已被删除/);
    return gone ? { ok: false, gone: true, reason: gone[0] } : { ok: false, notReady: true };
  }
  if (!String(location.pathname || "").includes(noteId)) return { ok: false, notReady: true };
  const u = s.user ? un(s.user.userInfo) : null;
  const me = u && (u.user_id || u.userId) || "";
  const ii = n.interactInfo || {};
  const count = String(ii.commentCount ?? "").trim();
  const hasComments = !!count && count !== "0";
  const c = entry.comments || {};
  const loaded = !!un(c.firstRequestFinish);
  const list = un(c.list) || [];
  if (!loaded && hasComments) {
    const snap = globalThis.__xhsCommentSnap = globalThis.__xhsCommentSnap || {};
    if (snap.href !== location.href) {
      snap.href = location.href;
      snap.at = Date.now();
    }
    if (Date.now() - snap.at < 6e3) return { ok: false, notReady: true };
  }
  const clean = (x) => String(x ?? "").replace(/\s+/g, " ").trim();
  const pick = (x) => ({
    id: x.id || "",
    userId: x.userInfo && x.userInfo.userId || "",
    nickname: clean(x.userInfo && x.userInfo.nickname).slice(0, 30),
    content: clean(x.content).slice(0, 200),
    likeCount: clean(x.likeCount),
    createTime: Number(x.createTime) || 0,
    inDom: !!(x.id && document.getElementById("comment-" + x.id))
  });
  let mine = false;
  for (const x of list) {
    if (x && x.userInfo && x.userInfo.userId === me) mine = true;
    for (const y of x && x.subComments || []) if (y && y.userInfo && y.userInfo.userId === me) mine = true;
  }
  const comments = list.filter((x) => x && x.id).slice(0, 20).map((x) => ({
    ...pick(x),
    subCount: Number.parseInt(x.subCommentCount, 10) || (x.subComments || []).length,
    subs: (x.subComments || []).filter((y) => y && y.id).slice(0, 3).map(pick)
  }));
  return {
    ok: true,
    me,
    loaded,
    mine,
    comments,
    note: {
      noteId,
      title: n.title || "",
      desc: n.desc || "",
      tags: (n.tagList || []).map((t) => t.name).filter(Boolean),
      userId: n.user && n.user.userId || "",
      nickname: n.user && n.user.nickname || "",
      time: n.time || null,
      commentCount: count
    }
  };
}
async function pagePostComment(noteId, text, target) {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (x) => String(x ?? "").replace(/\s+/g, "");
  const visible = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) !== 0;
  };
  const VERIFY = /安全验证|请完成验证|拖动滑块|向右滑动|滑动验证|点击完成验证|人机验证/;
  const LIMIT = /操作频繁|访问频繁|请求频繁|频繁操作|频次异常|操作太快|请稍后再试|稍后再试|账号异常|账号存在异常|违反社区|功能受限|被限制|安全限制|访问链接异常|禁言|暂时无法进行|无法评论|评论失败/;
  const blocked = () => {
    if (/captcha|\/website-login\//i.test(location.href)) return { kind: "verify", reason: "小红书跳转到了验证或登录页面" };
    if ([...document.querySelectorAll('#red-captcha, [class*="captcha"], iframe[src*="captcha"], iframe[src*="verify"]')].some(visible)) {
      return { kind: "verify", reason: "小红书弹出了验证码" };
    }
    const t = [...document.querySelectorAll('[class*="toast"], [class*="Toast"], [class*="modal"], [class*="dialog"], [class*="verify"], [class*="notice"]')].filter(visible).map((e2) => (e2.innerText || "").trim()).filter((x) => x && x.length < 300).join("\n");
    if (VERIFY.test(t)) return { kind: "verify", reason: "小红书要求安全验证：" + t.match(VERIFY)[0] };
    if (LIMIT.test(t)) return { kind: "limit", reason: "小红书提示：" + t.match(LIMIT)[0] };
    return null;
  };
  const s = window.__INITIAL_STATE__;
  const entry = () => {
    const m = s && s.note ? un(s.note.noteDetailMap) || {} : {};
    return m[noteId];
  };
  const no = (reason) => ({ ok: false, clicked: false, reason });
  const replyingTo = () => {
    try {
      const pinia = document.querySelector("#app").__vue_app__.config.globalProperties.$pinia;
      const st = pinia && pinia._s.get("note");
      const ct = st && un(st.commentTarget);
      return ct && ct.id || "";
    } catch {
      return null;
    }
  };
  if (!String(location.pathname || "").includes(noteId)) return no("页面上显示的不是这篇帖子，没发");
  const e = entry();
  if (!e || !e.note) return no("帖子数据没出来，没发");
  const u = s.user ? un(s.user.userInfo) : null;
  const me = u && (u.user_id || u.userId) || "";
  if (!me) return no("读不到当前登录的账号，没发");
  const wanted = norm(text);
  if (!wanted) return no("没有要发的内容");
  const before = new Set();
  const walk = (l) => (l || []).forEach((c) => {
    if (c && c.id) {
      before.add(c.id);
      walk(c.subComments);
    }
  });
  walk(un((e.comments || {}).list));
  document.querySelectorAll('[id^="comment-"]').forEach((el) => before.add(el.id.slice(8)));
  const editors = () => [...document.querySelectorAll("#content-textarea")].filter((x) => x.isContentEditable !== false);
  const cancelBtn = () => document.querySelector(".engage-bar .right-btn-area button.cancel");
  const clear = async (ed2) => {
    try {
      if (ed2 && (ed2.innerText || "").trim()) {
        ed2.focus();
        const r = document.createRange();
        r.selectNodeContents(ed2);
        const sel2 = getSelection();
        sel2.removeAllRanges();
        sel2.addRange(r);
        document.execCommand("delete");
      }
      const c = cancelBtn();
      if (c) c.click();
      await sleep(200);
    } catch {
    }
  };
  let eds = editors();
  if (eds.length !== 1) return no(eds.length ? "页面上有不止一个评论输入框，没发" : "找不到评论输入框（可能关了评论），没发");
  if ((eds[0].innerText || "").trim()) return no("输入框里已经有字（可能是你在打），不覆盖，没发");
  if (target) {
    const el = document.getElementById("comment-" + target.id);
    const author = el && el.querySelector("[data-user-id]");
    if (!el || !author || author.getAttribute("data-user-id") !== target.userId) return no("要回复的那条评论不在页面上，或者对不上，没发");
    const btn = el.querySelector(".right .interactions .reply");
    if (!btn) return no("找不到那条评论的「回复」按钮，没发");
    btn.click();
    await sleep(800);
    if (replyingTo() !== target.id) {
      await clear(editors()[0]);
      return no("点了「回复」，但页面没记下在回复这条评论，没发");
    }
  } else {
    if (replyingTo() !== "") {
      const c = cancelBtn();
      if (c) {
        c.click();
        await sleep(400);
      }
      if (replyingTo() !== "") return no("页面还停在回复别人的状态，没发");
    }
    const act = document.querySelector(".engage-bar .inner-when-not-active");
    if (act && visible(act)) {
      act.click();
      await sleep(600);
    }
    if (replyingTo() !== "") {
      await clear(editors()[0]);
      return no("页面变成了在回复别人，没发");
    }
  }
  eds = editors();
  if (eds.length !== 1) return no("评论输入框变了，没发");
  const ed = eds[0];
  if ((ed.innerText || "").trim()) {
    await clear(ed);
    return no("输入框里已经有字，不覆盖，没发");
  }
  ed.focus();
  const range = document.createRange();
  range.selectNodeContents(ed);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  document.execCommand("insertText", false, text);
  await sleep(300);
  if (norm(ed.innerText) !== wanted) {
    await clear(ed);
    return no("文字没写对，没发");
  }
  let sub = null;
  for (let i = 0; i < 10 && !sub; i++) {
    const b = [...document.querySelectorAll(".engage-bar .right-btn-area button.submit")];
    if (b.length === 1 && !b[0].disabled) sub = b[0];
    else await sleep(200);
  }
  if (!sub) {
    await clear(ed);
    return no("发送按钮没亮，没发");
  }
  sub.click();
  const found = () => {
    let hit = "";
    const scan = (l) => (l || []).forEach((c) => {
      if (!c || hit) return;
      if (c.id && !before.has(c.id) && c.userInfo && c.userInfo.userId === me && norm(c.content).includes(wanted)) hit = c.id;
      scan(c.subComments);
    });
    scan(un(((entry() || {}).comments || {}).list));
    if (hit) return hit;
    for (const el of document.querySelectorAll('[id^="comment-"]')) {
      const id = el.id.slice(8);
      if (before.has(id)) continue;
      if (el.querySelector(`[data-user-id="${me}"]`) && norm(el.innerText).includes(wanted)) return id;
    }
    return "";
  };
  const end = Date.now() + 1e4;
  let doneAt = 0;
  let commentId = "";
  while (Date.now() < end) {
    await sleep(400);
    if (!commentId) {
      commentId = found();
      if (commentId) doneAt = Date.now();
    }
    const block = blocked();
    if (block) return commentId ? { ok: true, clicked: true, commentId, block } : { ok: false, clicked: true, uncertain: true, block, reason: block.reason };
    if (commentId && Date.now() - doneAt >= 1200) return { ok: true, clicked: true, commentId };
  }
  return commentId ? { ok: true, clicked: true, commentId } : { ok: false, clicked: true, uncertain: true, reason: "点了发送，10 秒内没确认到自己的评论" };
}
function pageReadNotices(key) {
  const un = (v) => v && typeof v === "object" && "_value" in v ? v._value : v;
  const n = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.notification;
  if (!n || !/\/notification/.test(location.pathname)) return { notReady: true };
  const TAB = { mentions: 0, likes: 1, connections: 2 };
  const map = un(n.notificationMap) || {};
  const box = map[key];
  const list = box ? un(box.messageList) || [] : [];
  if (un(n.activeTabKey) !== TAB[key] || un(n.isFetching)) return { notReady: true };
  if (!list.length) {
    const snap = globalThis.__xhsNoticeSnap = globalThis.__xhsNoticeSnap || {};
    if (snap.key !== key || snap.href !== location.href) {
      snap.key = key;
      snap.href = location.href;
      snap.at = Date.now();
    }
    if (Date.now() - snap.at < 3e3) return { notReady: true };
  }
  const items = list.filter((m) => m && m.id).map((m) => {
    const u = m.userInfo || m.user || {};
    const c = m.commentInfo || {};
    const it = m.itemInfo || {};
    return {
      id: String(m.id),
      type: String(m.type || ""),
      title: String(m.title || "").slice(0, 30),
      time: Number(m.time) || 0,
      userId: String(u.userid || u.userId || ""),
      nickname: String(u.nickname || "").slice(0, 30),
      text: String(c.content || "").replace(/\s+/g, " ").trim().slice(0, 200),
      commentId: String(c.id || ""),
      noteId: String(it.id || "")
    };
  });
  return { ok: true, key, items };
}
function pageOpenNoticeTab(label) {
  const el = [...document.querySelectorAll('.badge-container, [class*="tab"]')].map((x) => [...x.querySelectorAll("*")].concat(x).find((y) => y.children.length === 0 && (y.textContent || "").trim() === label)).find(Boolean);
  if (!el) return { ok: false, reason: `找不到「${label}」这一栏` };
  (el.closest('[class*="tab"]') || el.closest(".badge-container") || el).click();
  return { ok: true };
}
export {
  pageDetectBlock,
  pageLikeNote,
  pageOpenNoticeTab,
  pagePostComment,
  pageProbe,
  pageReadChat,
  pageReadChatList,
  pageReadNote,
  pageReadNoteComments,
  pageReadNotices,
  pageReadProfile,
  pageReadSearchNotes,
  pageSearchScroll,
  pageSearchSortNewest,
  pageSearchState,
  pageSendChat
};
