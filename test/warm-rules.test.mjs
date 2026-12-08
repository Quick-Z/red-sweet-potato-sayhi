import { test } from "node:test";
import assert from "node:assert/strict";
import { dmGate, warmDue, newInteractions, noticeKind, commentPick, canComment, WARM_WAIT_MS } from "../extension/lib/rules.js";
import { pageReadNotices, pageOpenNoticeTab } from "../extension/lib/page.js";
const NOW = Date.UTC(2026, 11, 1, 6);
const DAY = 864e5;
const base = (extra = {}) => ({
  userId: "u1",
  status: "qualified",
  positionId: "p1",
  source: { noteId: "n1" },
  sourceNote: { title: "t", desc: "有正文的帖子内容", time: NOW - DAY },
  screen: { stage: "profile", fit: "yes", score: 90, reasons: ["合适"] },
  ...extra
});
const sent = (at = NOW - 36e5) => ({ comment: { state: "sent", at, text: "好看" } });
test("[暖场 rules] dmGate：留言关着照常私信；开着先留言、等互动、AI 说可以才私信", () => {
  assert.equal(dmGate(base(), { commentLine: false, now: NOW }), "go", "留言关着：直接私信");
  assert.equal(dmGate(base(), { commentLine: true, now: NOW }), "comment", "能留言：先留言");
  assert.equal(dmGate(base({ sourceNote: { title: "t", desc: "", time: NOW } }), { commentLine: true, now: NOW }), "go", "没读到正文、没法留言：照常私信");
  assert.equal(dmGate(base({ comment: { state: "skipped" } }), { commentLine: true, now: NOW }), "go", "AI 觉得不适合留言：照常私信");
  assert.equal(dmGate(base({ comment: { state: "failed" } }), { commentLine: true, now: NOW }), "go", "留言没发成：照常私信");
  assert.equal(dmGate(base(sent()), { commentLine: true, now: NOW }), "wait", "留过言：等");
  assert.equal(dmGate(base({ comment: { state: "unknown" } }), { commentLine: true, now: NOW }), "wait", "留言不确定也算留过");
  assert.equal(dmGate(base({ ...sent(), warm: { dm: true } }), { commentLine: true, now: NOW }), "go");
  assert.equal(dmGate(base({ ...sent(), warm: { dm: false } }), { commentLine: true, now: NOW }), "no");
  assert.equal(dmGate(base({ ...sent(), warm: { dm: false } }), { commentLine: false, now: NOW }), "no", "AI 说过先不私信：关掉留言也不私信");
  assert.equal(dmGate(base({ ...sent(), warm: { dm: true } }), { commentLine: false, now: NOW }), "go");
  assert.equal(canComment(base(sent()), NOW), false, "评过的不再评");
});
test("[暖场 rules] warmDue：互动够 2 回；合适的人留言满 1 天；说「先不」以后有新互动再判断", () => {
  const two = [{ id: "a" }, { id: "b" }];
  assert.equal(warmDue(base(sent()), NOW), false, "刚留言、没互动：等");
  assert.equal(warmDue(base({ ...sent(), interactions: [{ id: "a" }] }), NOW), false, "1 回不够");
  assert.equal(warmDue(base({ ...sent(), interactions: two }), NOW), true);
  assert.equal(warmDue(base(sent(NOW - WARM_WAIT_MS - 1e3)), NOW), true, "合适的人留言满 1 天");
  assert.equal(warmDue(base({ status: "maybe", ...sent(NOW - 3 * DAY) }), NOW), false, "待定的人只看互动够不够");
  assert.equal(warmDue(base({ status: "maybe", ...sent(), interactions: two }), NOW), true);
  assert.equal(warmDue(base({ ...sent(), interactions: two, warm: { dm: false, n: 2 } }), NOW), false, "判断过、没新互动：不再判断");
  assert.equal(warmDue(base({ ...sent(), interactions: [...two, { id: "c" }], warm: { dm: false, n: 2 } }), NOW), true, "有新互动：再判断");
  assert.equal(warmDue(base({ ...sent(), interactions: two, warm: { dm: true, n: 2 } }), NOW), false, "已经说可以：不再判断");
  assert.equal(warmDue(base({ comment: { state: "skipped", at: NOW - 3 * DAY } }), NOW), false, "没留过言：不用判断");
});
test("[暖场 rules] 通知怎么算互动：这个人、评论之后、按 id 去重；四种都认", () => {
  const c = base({ ...sent(NOW - 36e5), interactions: [{ id: "old" }] });
  const t = (ms) => Math.floor(ms / 1e3);
  const notices = [
    { id: "old", type: "comment/comment", userId: "u1", time: t(NOW) },
    { id: "r", type: "comment/comment", userId: "u1", time: t(NOW), text: "谢谢" },
    { id: "lc", type: "liked/comment", userId: "u1", time: t(NOW) },
    { id: "f", type: "follow/you", userId: "u1", time: t(NOW) },
    { id: "li", type: "liked/item", userId: "u1", time: t(NOW) },
    { id: "ci", type: "comment/item", userId: "u1", time: t(NOW) },
    { id: "fv", type: "faved/item", userId: "u1", time: t(NOW) },
    { id: "early", type: "follow/you", userId: "u1", time: t(NOW - 2 * DAY) },
    { id: "other", type: "follow/you", userId: "u2", time: t(NOW) }
  ];
  assert.deepEqual(
    newInteractions(c, notices).map((x) => x.kind),
    ["回复了我们的评论", "赞了我们的评论", "关注了我们", "赞了我们的帖子", "评论了我们的帖子", "收藏了我们的帖子"]
  );
  assert.equal(noticeKind("something/new"), "和我们互动了");
  assert.deepEqual(newInteractions(base(), notices), [], "没留过言：不算");
});
test("[暖场 rules] 留言先评合适的人，再评待定的人", () => {
  const m = base({ userId: "m", status: "maybe", sourceNote: { title: "t", desc: "有正文的帖子内容", time: NOW - 6e4 } });
  const q = base({ userId: "q", sourceNote: { title: "t", desc: "有正文的帖子内容", time: NOW - 5 * DAY } });
  assert.equal(commentPick([m, q], { now: NOW }).userId, "q");
  assert.equal(commentPick([m], { now: NOW, statuses: ["qualified"] }), null);
});
function noticePage({ active = 0, lists = {}, fetching = false, path = "/notification" } = {}) {
  globalThis.location = { href: "https://www.xiaohongshu.com" + path, pathname: path };
  const map = {};
  for (const k of ["mentions", "likes", "connections"]) map[k] = { messageList: { _value: lists[k] || [] }, hasMore: false, cursor: "" };
  globalThis.window = { __INITIAL_STATE__: { notification: { activeTabKey: { _value: active }, isFetching: { _value: fetching }, notificationMap: { _value: map } } } };
}
test("[暖场 page] 读通知页：当前这一栏读出谁、什么类型、说了什么；不是这一栏、还在加载就等", () => {
  noticePage({ active: 0, lists: { mentions: [{ id: 1, type: "comment/comment", title: "回复了你的评论", time: 1796e6, userInfo: { userid: "u1", nickname: "小A" }, commentInfo: { id: "c1", content: "谢谢\n夸奖" }, itemInfo: { id: "n1" } }] } });
  assert.deepEqual(pageReadNotices("mentions").items, [{ id: "1", type: "comment/comment", title: "回复了你的评论", time: 1796e6, userId: "u1", nickname: "小A", text: "谢谢 夸奖", commentId: "c1", noteId: "n1" }]);
  assert.equal(pageReadNotices("likes").notReady, true, "现在显示的不是「赞和收藏」");
  noticePage({ active: 2, lists: { connections: [{ id: 9, type: "follow/you", title: "开始关注你了", time: 1, user: { userid: "u2" } }] } });
  assert.equal(pageReadNotices("connections").items[0].userId, "u2", "新增关注里用户在 user 字段");
  noticePage({ active: 1, fetching: true, lists: { likes: [{ id: 2, type: "liked/item", userInfo: { userid: "u3" } }] } });
  assert.equal(pageReadNotices("likes").notReady, true, "还在加载");
  noticePage({ path: "/explore" });
  assert.equal(pageReadNotices("mentions").notReady, true, "不在通知页");
});
test("[暖场 page] 切栏目：点栏目名", () => {
  let clicked = "";
  const label = (text) => ({ children: [], textContent: text, closest: () => ({ click() {
    clicked = text;
  } }) });
  const tabs = ["评论和@", "赞和收藏", "新增关注"].map((t) => ({ querySelectorAll: () => [label(t)], children: [1], textContent: t }));
  globalThis.document = { querySelectorAll: () => tabs };
  assert.deepEqual(pageOpenNoticeTab("赞和收藏"), { ok: true });
  assert.equal(clicked, "赞和收藏");
  assert.equal(pageOpenNoticeTab("不存在").ok, false);
});
