import { test } from "node:test";
import assert from "node:assert/strict";
import { pageReadNoteComments, pagePostComment } from "../extension/lib/page.js";
const NOTE = "note00000000000000000001";
const ME = "me0000000000000000000001";
const A = "aaaaaaaaaaaaaaaaaaaaaaaa";
const ref = (v) => ({ _value: v });
const comment = (id, userId, content, subs = []) => ({ id, content, likeCount: "2", createTime: 1, subCommentCount: String(subs.length), subComments: subs, userInfo: { userId, nickname: userId === ME ? "测试账号" : "网友" + id } });
function commentPage({
  shown = NOTE,
  comments = [],
  loaded = true,
  commentCount = String(comments.length),
  editorText = "",
  insertWorks = true,
  posts = true,
  replyWorks = true,
  stuckReply = null,
  cancelWorks = true,
  toast = "",
  domIds = null,
  noteAuthor = A
} = {}) {
  const page = { editorText, submitClicks: 0, cancelClicks: 0, activated: 0, inserted: [], toastShown: false };
  const list = comments;
  const entry = { note: { noteId: NOTE, title: "小户型改造", desc: "奶油色墙面", tagList: [{ name: "装修" }], user: { userId: noteAuthor, nickname: "小A" }, time: 1, interactInfo: { commentCount } }, comments: { list: ref(list), firstRequestFinish: ref(loaded) } };
  globalThis.window = { __INITIAL_STATE__: { note: { noteDetailMap: ref({ [NOTE]: entry }) }, user: { userInfo: ref({ user_id: ME }) } } };
  globalThis.location = { href: `https://www.xiaohongshu.com/explore/${shown}?xsec_token=t`, pathname: `/explore/${shown}` };
  globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
  globalThis.getSelection = () => ({ removeAllRanges() {
  }, addRange() {
  } });
  const noteStore = { commentTarget: stuckReply ? { ...stuckReply } : {} };
  const editor = { isContentEditable: true, get innerText() {
    return page.editorText;
  }, focus() {
  } };
  const submit = {
    get disabled() {
      return !page.editorText.trim();
    },
    click() {
      page.submitClicks++;
      if (toast) page.toastShown = true;
      if (!posts) return;
      const mine = comment("new" + page.submitClicks, ME, page.editorText);
      const target = noteStore.commentTarget && noteStore.commentTarget.id && list.find((c) => c.id === noteStore.commentTarget.id);
      if (target) target.subComments.push(mine);
      else list.push(mine);
    }
  };
  const cancel = { click() {
    page.cancelClicks++;
    if (cancelWorks) noteStore.commentTarget = {};
    page.editorText = "";
  } };
  const overlay = { getClientRects: () => [1], click() {
    page.activated++;
  } };
  const ids = domIds || list.map((c) => c.id);
  const commentEl = (id) => {
    const c = list.find((x) => x.id === id);
    if (!c || !ids.includes(id)) return null;
    return {
      id: "comment-" + id,
      get innerText() {
        return c.content;
      },
      querySelector(sel) {
        if (sel.startsWith("[data-user-id")) return { getAttribute: () => c.userInfo.userId };
        if (sel === ".right .interactions .reply") return { click() {
          if (replyWorks) noteStore.commentTarget = c;
        } };
        return null;
      }
    };
  };
  const toastEl = { innerText: toast, getClientRects: () => [1] };
  globalThis.document = {
    body: { innerText: "" },
    getElementById: (id) => commentEl(id.replace(/^comment-/, "")),
    createRange: () => ({ selectNodeContents() {
    } }),
    execCommand(cmd, _ui, text) {
      if (cmd === "insertText" && insertWorks) {
        page.editorText += text;
        page.inserted.push(text);
      }
      if (cmd === "delete") page.editorText = "";
      return true;
    },
    querySelector(sel) {
      if (sel === "#app") return { __vue_app__: { config: { globalProperties: { $pinia: { _s: new Map([["note", noteStore]]) } } } } };
      if (sel === ".engage-bar .right-btn-area button.cancel") return cancel;
      if (sel === ".engage-bar .inner-when-not-active") return overlay;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "#content-textarea") return [editor];
      if (sel === ".engage-bar .right-btn-area button.submit") return [submit];
      if (sel === '[id^="comment-"]') return ids.map(commentEl).filter(Boolean);
      if (sel.includes("toast") && page.toastShown) return [toastEl];
      return [];
    }
  };
  return { page, list, noteStore };
}
async function run(t, ...args) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const p = pagePostComment(...args);
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(400);
  }
  return p;
}
test("[评论 page] 读帖子和评论：内容、楼中楼、页面上有没有、我评论过没有；不是这篇、评论还没加载完就等", () => {
  commentPage({ comments: [comment("c1", A, "墙面颜色好温柔", [comment("s1", "b", "同感")])] });
  const r = pageReadNoteComments(NOTE);
  assert.equal(r.ok, true);
  assert.equal(r.me, ME);
  assert.equal(r.mine, false);
  assert.equal(r.loaded, true);
  assert.deepEqual(r.note.tags, ["装修"]);
  assert.equal(r.comments[0].content, "墙面颜色好温柔");
  assert.equal(r.comments[0].subCount, 1);
  assert.equal(r.comments[0].subs[0].content, "同感");
  assert.equal(r.comments[0].inDom, true);
  commentPage({ comments: [comment("c1", A, "好看", [comment("s1", ME, "谢谢")])] });
  assert.equal(pageReadNoteComments(NOTE).mine, true, "楼中楼里有我的：算评论过");
  commentPage({ shown: "another-note" });
  assert.equal(pageReadNoteComments(NOTE).notReady, true);
  globalThis.__xhsCommentSnap = null;
  commentPage({ comments: [], loaded: false, commentCount: "5" });
  assert.equal(pageReadNoteComments(NOTE).notReady, true, "有评论但还没加载：先等");
});
test("[评论 page] 直接评论帖子：点开输入框、写字、只点一次发送，数据里出现我的新评论才算发出", async (t) => {
  const { page, list } = commentPage({ comments: [comment("c1", A, "墙面颜色好温柔")] });
  const r = await run(t, NOTE, "奶油色墙面配原木柜子好温柔", null);
  assert.deepEqual(r, { ok: true, clicked: true, commentId: "new1" });
  assert.equal(page.submitClicks, 1);
  assert.equal(page.activated, 1);
  assert.equal(list.length, 2, "发成了一级评论");
  assert.equal(list[0].subComments.length, 0, "没有挂到别人楼里");
});
test("[评论 page] 回复楼中楼：点那条评论的「回复」，页面记下回复对象是它才写字，发出去挂在它下面", async (t) => {
  const { page, list } = commentPage({ comments: [comment("c1", A, "墙面颜色好温柔"), comment("c2", "b", "柜子在哪买的")] });
  const r = await run(t, NOTE, "同问，柜子的木纹好自然", { id: "c2", userId: "b", nickname: "网友c2" });
  assert.equal(r.ok, true);
  assert.equal(page.submitClicks, 1);
  assert.equal(list[1].subComments.length, 1, "回复挂在 c2 下面");
  assert.equal(list[0].subComments.length, 0);
});
test("[评论 page] 不点发送的情况：哪一步不对都不发，写进去的字清掉", async (t) => {
  const two = () => [comment("c1", A, "墙面颜色好温柔"), comment("c2", "b", "柜子在哪买的")];
  const target = { id: "c2", userId: "b", nickname: "网友c2" };
  const cases = [
    ["地址不是这篇", { shown: "another" }, null, /不是这篇/],
    ["输入框里有你的字", { editorText: "我自己在打的字" }, null, /已经有字/],
    ["回复的评论不在页面上", { comments: two(), domIds: ["c1"] }, target, /不在页面上/],
    ["回复的评论作者对不上", { comments: two() }, { ...target, userId: "someone-else" }, /对不上/],
    ["点了回复页面没记下", { comments: two(), replyWorks: false }, target, /没记下在回复/],
    ["还停在回复别人、取消不掉", { comments: two(), stuckReply: { id: "c1" }, cancelWorks: false }, null, /回复别人/],
    ["字没写进去", { insertWorks: false }, null, /没写对/]
  ];
  for (const [why, opt, tgt, re] of cases) {
    const { page } = commentPage(opt);
    const r = await run(t, NOTE, "奶油色墙面配原木柜子好温柔", tgt);
    t.mock.timers.reset();
    assert.equal(r.ok, false, why);
    assert.equal(r.clicked, false, why);
    assert.match(r.reason, re, why);
    assert.equal(page.submitClicks, 0, `${why}：没点发送`);
    if (why !== "输入框里有你的字") assert.equal(page.editorText, "", `${why}：输入框里没留下字`);
    else assert.equal(page.editorText, "我自己在打的字", "你的字没被动过");
  }
});
test("[评论 page] 一开始停在回复别人的状态：先取消，确认没在回复任何人，再发成一级评论", async (t) => {
  const { page, list } = commentPage({ comments: [comment("c1", A, "墙面颜色好温柔")], stuckReply: { id: "c1" } });
  const r = await run(t, NOTE, "奶油色墙面配原木柜子好温柔", null);
  assert.equal(r.ok, true);
  assert.equal(page.cancelClicks, 1);
  assert.equal(list.length, 2);
  assert.equal(list[0].subComments.length, 0, "没有发成 c1 的楼中楼");
});
test("[评论 page] 点了发送 10 秒没确认到：不确定，只点了一次", async (t) => {
  const { page } = commentPage({ posts: false });
  const r = await run(t, NOTE, "奶油色墙面配原木柜子好温柔", null);
  assert.equal(r.ok, false);
  assert.equal(r.clicked, true);
  assert.equal(r.uncertain, true);
  assert.equal(page.submitClicks, 1);
});
test("[评论 page] 点了发送弹出「禁言」「操作频繁」：马上带回 block", async (t) => {
  let { page } = commentPage({ posts: false, toast: "当前账号已被禁言" });
  let r = await run(t, NOTE, "奶油色墙面配原木柜子好温柔", null);
  t.mock.timers.reset();
  assert.deepEqual([r.ok, r.clicked, r.uncertain], [false, true, true]);
  assert.deepEqual(r.block, { kind: "limit", reason: "小红书提示：禁言" });
  assert.equal(page.submitClicks, 1);
  ({ page } = commentPage({ toast: "操作太快，请稍后再试" }));
  r = await run(t, NOTE, "奶油色墙面配原木柜子好温柔", null);
  assert.equal(r.ok, true, "评论出现了：算发出");
  assert.equal(r.block.kind, "limit", "同时带回 block，后台会暂停");
});
