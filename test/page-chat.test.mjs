import { test } from "node:test";
import assert from "node:assert/strict";
import { pageSendChat, pageReadChat } from "../extension/lib/page.js";
const A = "aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "bbbbbbbbbbbbbbbbbbbbbbbb";
if (typeof globalThis.KeyboardEvent === "undefined") {
  globalThis.KeyboardEvent = class KeyboardEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.key = init.key;
      this.code = init.code;
    }
  };
}
function chatPage({ url, activeId = "", summary, convs = [], editorText = "", messages = [] }) {
  const u = new URL(url);
  globalThis.location = { href: url, pathname: u.pathname, search: u.search };
  const page = { editorText, inserted: [], focused: 0, keys: [], bubbles: messages.filter((m) => m.me).map((m) => m.text), items: [], msgs: [] };
  const editor = {
    get innerText() {
      return page.editorText;
    },
    set innerText(v) {
      page.editorText = v;
    },
    focus() {
      page.focused++;
    },
    dispatchEvent(ev) {
      page.keys.push(ev.type);
      if (ev.type === "keydown" && ev.key === "Enter" && page.editorText.trim()) {
        page.bubbles.push(page.editorText);
        page.editorText = "";
      }
      return true;
    }
  };
  const active = activeId ? {
    getAttribute: (n) => n === "data-conv-id" ? activeId : null,
    querySelector: (sel) => sel === ".xhs-im-conv-item__summary-text" && summary !== void 0 ? { innerText: summary } : null
  } : null;
  const convItems = [...active ? [active] : [], ...convs.map((id) => ({
    getAttribute: (n) => n === "data-conv-id" ? id : null,
    querySelector: () => null
  }))];
  page.render = (msgs) => {
    page.msgs = msgs;
    page.items = msgs.map((m) => ({
      innerText: m.text || m.bubbleText || "",
      getAttribute: (n) => n === "data-content-type" ? m.type || "1" : n === "data-message-id" ? m.id : null,
      querySelector: (sel) => {
        if (sel === ".chat-item__bubble--me") return m.me ? { innerText: m.text } : null;
        if (sel === ".xhs-im-bubble__text") return m.text ? { innerText: m.text } : null;
        if (sel === ".chat-item__bubble") return m.text ? null : { className: m.cls || (m.type === "2" ? "chat-item__bubble chat-item__bubble--image" : "chat-item__bubble"), innerText: m.bubbleText || "" };
        return null;
      },
      querySelectorAll: () => (m.images || []).map((src) => ({ currentSrc: src, src, alt: "图片消息", classList: { contains: () => false } }))
    }));
  };
  page.render(messages);
  const list = {
    get innerText() {
      return page.msgs.map((m) => m.text).join("\n");
    },
    querySelectorAll: (sel) => sel === ".chat-item" ? page.items : []
  };
  globalThis.document = {
    body: { get innerText() {
      return list.innerText;
    } },
    querySelector(sel) {
      if (sel.startsWith(".xhs-im-input-bar-editor")) return editor;
      if (sel === ".xhs-im-conv-item--active") return active;
      if (sel === ".xhs-im-msg-list") return list;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === ".chat-item__bubble--me") return page.bubbles.map((t) => ({ innerText: t }));
      if (sel === ".xhs-im-conv-item") return convItems;
      return [];
    },
    createRange: () => ({ selectNodeContents() {
    } }),
    execCommand(cmd, _ui, value) {
      if (cmd === "insertText") {
        page.inserted.push(value);
        page.editorText = value;
      }
      return true;
    }
  };
  globalThis.window = { getSelection: () => ({ removeAllRanges() {
  }, addRange() {
  } }) };
  return page;
}
const untouched = (page, before) => {
  assert.equal(page.editorText, before, "输入框里的字没被改");
  assert.deepEqual(page.inserted, [], "没往输入框写字");
  assert.equal(page.focused, 0, "没去点输入框");
  assert.deepEqual(page.keys, [], "没按回车");
};
test("[page 发送] 左边选中的会话不是这个人：skip，没往输入框写字（地址里的 openUid 对也不行）", async () => {
  const page = chatPage({ url: `https://www.xiaohongshu.com/chat?openUid=${B}`, activeId: A });
  const r = await pageSendChat("你好，看到你的作品集", B);
  assert.equal(r.ok, false);
  assert.equal(r.skip, true);
  assert.match(r.reason, /不是这个人/);
  untouched(page, "");
  assert.equal(page.bubbles.length, 0, "没有发出去");
});
test("[page 发送] 没有选中的会话、地址里的 openUid 不是这个人（或者没有）：skip，没往输入框写字", async () => {
  for (const url of [`https://www.xiaohongshu.com/chat?openUid=${A}`, "https://www.xiaohongshu.com/chat"]) {
    const page = chatPage({ url });
    const r = await pageSendChat("你好", B);
    assert.equal(r.skip, true, url);
    assert.equal(r.ok, false, url);
    untouched(page, "");
  }
});
test("[page 发送] 没有选中的会话、openUid 是这个人：照常写进输入框、按回车、确认发出", async () => {
  const page = chatPage({ url: `https://www.xiaohongshu.com/chat?openUid=${B}` });
  const r = await pageSendChat("你好，看到你的作品集", B);
  assert.deepEqual(r, { ok: true, sent: true });
  assert.deepEqual(page.inserted, ["你好，看到你的作品集"]);
  assert.ok(page.keys.includes("keydown"));
  assert.deepEqual(page.bubbles, ["你好，看到你的作品集"]);
});
test("[page 发送] 选中的会话是这个人：以选中的为准（地址里的 openUid 是别人也照常发）；输入框里只有换行不算有字", async () => {
  let page = chatPage({ url: `https://www.xiaohongshu.com/chat?openUid=${A}`, activeId: B });
  let r = await pageSendChat("在的", B);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(page.inserted, ["在的"]);
  page = chatPage({ url: `https://www.xiaohongshu.com/chat?openUid=${B}`, activeId: B, editorText: "\n" });
  r = await pageSendChat("在的", B);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(page.inserted, ["在的"]);
});
test("[page 发送] 输入框里已经有字（你在打字）：skip，原来的字不被覆盖、不按回车", async () => {
  const draft = "我是本人，想和你聊聊";
  const page = chatPage({ url: `https://www.xiaohongshu.com/chat?openUid=${B}`, activeId: B, editorText: draft });
  const r = await pageSendChat("你好，看到你的作品集", B);
  assert.equal(r.ok, false);
  assert.equal(r.skip, true);
  assert.match(r.reason, /输入框/);
  untouched(page, draft);
  assert.equal(page.bubbles.length, 0);
});
const CHAT_B = `https://www.xiaohongshu.com/chat?openUid=${B}`;
const HELLO = { id: "m1", text: "你好", me: true };
const ZAIDE = { id: "m2", text: "在的", me: false };
const MSGS = [HELLO, { id: "m2", text: "你好，有什么事吗？", me: false }];
const OUT_HELLO = { remoteId: "m1", direction: "out", text: "你好" };
const IN_ZAIDE = { remoteId: "m2", direction: "in", text: "在的" };
function readClock(t) {
  delete globalThis.__xhsChatSnap;
  const clock = { now: 1764e9 };
  t.mock.method(Date, "now", () => clock.now);
  return clock;
}
function readerAt(clock, userId = B) {
  const t0 = clock.now;
  return (at) => {
    clock.now = t0 + at;
    return pageReadChat(userId);
  };
}
test("[page 读会话] 没有选中的会话、地址里的 openUid 不是这个人（或者没有）：notReady，不返回消息（过了很久也一样）", (t) => {
  const clock = readClock(t);
  for (const url of [`https://www.xiaohongshu.com/chat?openUid=${A}`, "https://www.xiaohongshu.com/chat"]) {
    chatPage({ url, messages: MSGS });
    const read2 = readerAt(clock);
    for (const at of [0, 1e4]) {
      const r = read2(at);
      assert.equal(r.notReady, true, url);
      assert.match(r.reason, /确认不了是这个人/, url);
      assert.ok(!r.ready && !r.messages, url);
    }
  }
  chatPage({ url: CHAT_B, activeId: A, summary: "你好，有什么事吗？", messages: MSGS });
  const read = readerAt(clock);
  for (const at of [0, 1e4]) {
    const r = read(at);
    assert.equal(r.notReady, true);
    assert.match(r.reason, /不是这个人的会话/);
  }
});
test("[page 读会话] 没有选中的会话但 openUid 是这个人 / 选中的就是这个人：内容稳定后读出消息", (t) => {
  const clock = readClock(t);
  const want = [
    { remoteId: "m1", direction: "out", text: "你好" },
    { remoteId: "m2", direction: "in", text: "你好，有什么事吗？" }
  ];
  chatPage({ url: "https://www.xiaohongshu.com/chat", activeId: B, summary: "你好，有什么事吗？", messages: MSGS });
  let read = readerAt(clock);
  assert.equal(read(0).notReady, true, "第一次读不算数");
  let r = read(600);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.equal(r.userId, B);
  assert.deepEqual(r.messages, want);
  assert.equal(r.canSend, true);
  assert.equal(r.summaryMatched, true);
  delete globalThis.__xhsChatSnap;
  chatPage({ url: CHAT_B, convs: [A], messages: MSGS });
  read = readerAt(clock);
  assert.equal(read(0).notReady, true, "第一次读不算数");
  r = read(3e3);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.equal(r.userId, B);
  assert.deepEqual(r.messages, want);
  assert.equal(r.canSend, true);
});
test("[page 读会话] 回归：消息列表容器出来了但还是空的，左边选中会话的摘要不空 → notReady（过了很久也一样），消息补上后才读", (t) => {
  const clock = readClock(t);
  const page = chatPage({ url: CHAT_B, activeId: B, summary: "在的", messages: [] });
  const read = readerAt(clock);
  for (const at of [0, 600, 5e3, 6e4]) {
    const r2 = read(at);
    assert.equal(r2.notReady, true, `${at}ms`);
    assert.match(r2.reason, /加载/, `${at}ms`);
    assert.ok(!r2.messages, `${at}ms`);
  }
  page.render([{ id: "s1", text: "对方关注或回复你之前，24小时内最多只能发1条文字消息", type: "4" }]);
  for (const at of [61e3, 61600, 63999]) assert.equal(read(at).notReady, true, `只有系统提示：${at}ms 还在加载`);
  page.render([HELLO, ZAIDE]);
  assert.equal(read(64e3).notReady, true, "消息刚补上：第一次读不算数");
  const r = read(64600);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.deepEqual(r.messages, [OUT_HELLO, IN_ZAIDE]);
});
test("[page 读会话] 第一次读到完整内容也不算数：notReady，记下快照；同一时刻再读还是 notReady", (t) => {
  const clock = readClock(t);
  chatPage({ url: CHAT_B, activeId: B, summary: "在的", messages: [HELLO, ZAIDE] });
  const read = readerAt(clock);
  const r = read(0);
  assert.equal(r.notReady, true);
  assert.match(r.reason, /加载/);
  assert.ok(!r.messages);
  assert.equal(globalThis.__xhsChatSnap.userId, B, "记下了这个人的快照");
  assert.equal(globalThis.__xhsChatSnap.since, clock.now);
  assert.equal(read(0).notReady, true, "才过 0 毫秒");
});
test("[page 读会话] 内容不变、过了 600ms、最后一条和摘要对上 → ready，summaryMatched=true（599ms 还不行）", (t) => {
  const clock = readClock(t);
  chatPage({ url: CHAT_B, activeId: B, summary: "在的", messages: [HELLO, ZAIDE] });
  const read = readerAt(clock);
  assert.equal(read(0).notReady, true);
  assert.equal(read(599).notReady, true, "599ms：还不够");
  const r = read(600);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.equal(r.ok, true);
  assert.equal(r.summaryMatched, true);
  assert.deepEqual(r.messages, [OUT_HELLO, IN_ZAIDE]);
  assert.equal(r.userId, B);
});
test("[page 读会话] 摘要被截断（…/...）、空白换行不同：按前缀也算对上，600ms 就 ready", (t) => {
  const clock = readClock(t);
  const LONG = "你好，我在找室内设计的工作，可以看看我的作品集吗";
  for (const summary of [LONG.slice(0, 12) + "…", LONG.slice(0, 10) + "...", " " + LONG.slice(0, 5) + "\n" + LONG.slice(5)]) {
    delete globalThis.__xhsChatSnap;
    chatPage({ url: CHAT_B, activeId: B, summary, messages: [HELLO, { id: "m2", text: LONG, me: false }] });
    const read = readerAt(clock);
    assert.equal(read(0).notReady, true, summary);
    const r = read(600);
    assert.equal(r.ready, true, `摘要「${summary}」：${JSON.stringify(r)}`);
    assert.equal(r.summaryMatched, true, summary);
  }
});
test("[page 读会话] 中途又渲染出一条（内容变了）→ 重新计时：从变的那一刻起再等 600ms", (t) => {
  const clock = readClock(t);
  const page = chatPage({ url: CHAT_B, activeId: B, summary: "在的", messages: [HELLO] });
  const read = readerAt(clock);
  assert.equal(read(0).notReady, true);
  assert.equal(read(400).notReady, true, "只读到「你好」，和摘要对不上");
  page.render([HELLO, ZAIDE]);
  let r = read(500);
  assert.equal(r.notReady, true, "内容变了：重新计时");
  assert.equal(globalThis.__xhsChatSnap.since, clock.now, "快照的起点换成了变的那一刻");
  r = read(1e3);
  assert.equal(r.notReady, true, "离第一次读已经 1000ms，但离内容变化才 500ms：还要等");
  r = read(1100);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.equal(r.summaryMatched, true);
  assert.deepEqual(r.messages, [OUT_HELLO, IN_ZAIDE], "两条都读到了");
});
test("[page 读会话] 回归：只渲染出我方「你好」、摘要是对方的「在的」→ 600ms 不算读完；3 秒内「在的」补上就能读到", (t) => {
  const clock = readClock(t);
  const page = chatPage({ url: CHAT_B, activeId: B, summary: "在的", messages: [HELLO] });
  const read = readerAt(clock);
  assert.equal(read(0).notReady, true);
  assert.equal(read(600).notReady, true, "最后一条「你好」和摘要「在的」对不上：600ms 不算读完");
  assert.equal(read(2999).notReady, true);
  page.render([HELLO, ZAIDE]);
  assert.equal(read(3e3).notReady, true, "内容变了，重新计时");
  const r = read(3600);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.deepEqual(r.messages, [OUT_HELLO, IN_ZAIDE]);
});
test("[page 读会话] 对方发了图片：记成「[图片]」带图片地址，和摘要「[图片]」对得上，600ms 就读完（12-03 Sakuraqvi 回归）", (t) => {
  const clock = readClock(t);
  const IMG = "https://msg-img.xhscdn.com/1040g07o328a1aalg6q005qjgdj9ks301dmb85h0?imageView2/2/format/jpg";
  chatPage({ url: CHAT_B, activeId: B, summary: "[图片]", messages: [HELLO, ZAIDE, { id: "m3", text: "", me: false, type: "2", images: [IMG] }] });
  const read = readerAt(clock);
  assert.equal(read(0).notReady, true);
  const r = read(600);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.equal(r.summaryMatched, true);
  assert.deepEqual(r.messages, [OUT_HELLO, IN_ZAIDE, { remoteId: "m3", direction: "in", text: "[图片]", ctype: "image", images: [IMG] }]);
});
test("[page 读会话] 没见过的消息类型（笔记卡片）：按气泡类名记成「[笔记] 标题」；摘要是占位、最后一条不是文字也算对上", (t) => {
  const clock = readClock(t);
  const NOTE = { id: "m3", text: "", me: false, type: "3", cls: "chat-item__bubble chat-item__bubble--note", bubbleText: "鸣人&雏田", images: ["https://sns-webpic-qc.xhscdn.com/cover.jpg"] };
  chatPage({ url: CHAT_B, activeId: B, summary: "[笔记] 鸣人&雏田", messages: [HELLO, ZAIDE, NOTE] });
  let read = readerAt(clock);
  assert.equal(read(0).notReady, true);
  let r = read(600);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.equal(r.summaryMatched, true);
  assert.deepEqual(r.messages[2], { remoteId: "m3", direction: "in", text: "[笔记] 鸣人&雏田", ctype: "note" }, "有封面图也不当成图片");
  delete globalThis.__xhsChatSnap;
  chatPage({ url: CHAT_B, activeId: B, summary: "[红包]", messages: [HELLO, ZAIDE, { id: "m4", text: "", me: false, type: "9" }] });
  read = readerAt(clock);
  assert.equal(read(0).notReady, true);
  r = read(600);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.equal(r.summaryMatched, true);
  assert.deepEqual(r.messages[2], { remoteId: "m4", direction: "in", text: "[消息]", ctype: "other" });
});
test("[page 读会话] 新会话（没有选中项、地址 openUid 对、只有系统提示、没有摘要）→ 稳定 3 秒后 ready 且 0 条", (t) => {
  const clock = readClock(t);
  chatPage({ url: CHAT_B, convs: [A], messages: [{ id: "s1", text: "对方关注或回复你之前，只能发送1条消息", type: "4" }] });
  const read = readerAt(clock);
  assert.equal(read(0).notReady, true, "第一次读不算数");
  const r = read(3e3);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.equal(r.userId, B);
  assert.deepEqual(r.messages, []);
  assert.equal(r.canSend, true);
  assert.match(r.hint, /对方关注或回复你之前/);
  delete globalThis.__xhsChatSnap;
  chatPage({ url: CHAT_B, convs: [A], messages: [] });
  const read2 = readerAt(clock);
  assert.equal(read2(0).notReady, true);
  const r2 = read2(3e3);
  assert.equal(r2.ready, true, JSON.stringify(r2));
  assert.deepEqual(r2.messages, []);
});
test("[page 读会话] 上一个人的快照不算：换到另一个人的会话，内容恰好一样（都是空会话）也要重新计时", (t) => {
  const clock = readClock(t);
  chatPage({ url: `https://www.xiaohongshu.com/chat?openUid=${A}`, convs: [B], messages: [] });
  const readA = readerAt(clock, A);
  assert.equal(readA(0).notReady, true);
  assert.equal(readA(3e3).ready, true, "前提：A 的空会话读完了");
  chatPage({ url: CHAT_B, convs: [A], messages: [] });
  const readB = readerAt(clock, B);
  const r = readB(1e4);
  assert.equal(r.notReady, true, "B 的第一次读不算数（快照是 A 的）");
  assert.equal(globalThis.__xhsChatSnap.userId, B);
  assert.equal(readB(13e3).ready, true);
});
