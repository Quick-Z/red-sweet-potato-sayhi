import { test } from "node:test";
import assert from "node:assert/strict";
import { pageLikeNote } from "../extension/lib/page.js";
import { likeTarget, needsLike, quotaLeft } from "../extension/lib/rules.js";
import { normalizeSettings, DEFAULT_SETTINGS, DAILY_MAX } from "../extension/lib/util.js";
const NOTE = "note00000000000000000001";
const HIM = "him000000000000000000001";
function likePage({ liked = false, author = HIM, buttons = 1, flips = true, refs = true, shown = NOTE, toast = "" } = {}) {
  const note = { noteId: NOTE, title: "我的作品集", user: { userId: author }, interactInfo: { liked, likedCount: "3" } };
  const map = { [NOTE]: { note } };
  globalThis.window = { __INITIAL_STATE__: { note: { noteDetailMap: refs ? { _value: map } : map } } };
  globalThis.location = { href: `https://www.xiaohongshu.com/explore/${shown}?xsec_token=t`, pathname: `/explore/${shown}` };
  globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
  const page = { clicks: 0, likeSelectors: [], toastShown: false };
  const press = () => {
    page.clicks++;
    if (flips) note.interactInfo.liked = true;
    if (toast) page.toastShown = true;
  };
  const lottie = { click: press };
  const btn = { querySelector: (sel) => sel === ".like-lottie" ? lottie : null, click: press };
  const toastEl = { innerText: toast, getClientRects: () => [1] };
  globalThis.document = {
    querySelectorAll: (sel) => {
      if (sel.includes("like-wrapper")) {
        page.likeSelectors.push(sel);
        return Array.from({ length: buttons }, () => btn);
      }
      if (sel.includes("toast") && page.toastShown) return [toastEl];
      return [];
    }
  };
  return page;
}
async function run(t, ...args) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const p = pageLikeNote(...args);
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(400);
  }
  return p;
}
test("[点赞 page] 没赞过：点一次，页面数据变成已赞就算成功", async (t) => {
  const page = likePage();
  const r = await run(t, NOTE, HIM);
  assert.deepEqual(r, { ok: true, clicked: true });
  assert.equal(page.clicks, 1, "只点了一次");
  assert.deepEqual(page.likeSelectors, [".interact-container .left .like-wrapper"], "点的是帖子底部互动栏里的点赞按钮");
});
test("[点赞 page] 已经赞过：不点（再点就是取消赞）", async (t) => {
  const page = likePage({ liked: true });
  const r = await run(t, NOTE, HIM);
  assert.deepEqual(r, { ok: true, already: true, clicked: false });
  assert.equal(page.clicks, 0);
});
test("[点赞 page] 点了 8 秒没确认到：不确定，绝不再点第二次", async (t) => {
  const page = likePage({ flips: false });
  const r = await run(t, NOTE, HIM);
  assert.equal(r.ok, false);
  assert.equal(r.clicked, true);
  assert.equal(r.uncertain, true);
  assert.match(r.reason, /没有确认到/);
  assert.equal(page.clicks, 1, "等待期间没有重点");
});
test("[点赞 page] 不点的情况：帖子不是他发的、读不到状态、按钮找不到或不止一个、帖子数据没出来", async (t) => {
  const cases = [
    [{ author: "someone-else" }, /不是他发的/],
    [{ liked: null }, /读不到点赞状态/],
    [{ buttons: 0 }, /找不到点赞按钮/],
    [{ buttons: 2 }, /不止一个/],
    [{ shown: "another-note-shown-on-page" }, /显示的不是这篇/]
  ];
  for (const [opt, why] of cases) {
    const page = likePage(opt);
    const r = await pageLikeNote(NOTE, HIM);
    assert.equal(r.ok, false, JSON.stringify(opt));
    assert.equal(r.clicked, false, JSON.stringify(opt));
    assert.match(r.reason, why);
    assert.equal(page.clicks, 0, `${JSON.stringify(opt)}：没点`);
  }
  likePage({ refs: false });
  const other = await pageLikeNote("another-note", HIM);
  assert.deepEqual([other.ok, other.clicked], [false, false], "页面上不是这篇帖子：不点");
  t.mock.timers.reset();
});
test("[点赞 page] 点完弹出「操作频繁」：马上带回 block（不等 8 秒提示就没了），只点了一次", async (t) => {
  const page = likePage({ flips: false, toast: "操作频繁，请稍后再试" });
  const r = await run(t, NOTE, HIM);
  assert.equal(r.ok, false);
  assert.equal(r.clicked, true);
  assert.equal(r.uncertain, true);
  assert.deepEqual(r.block, { kind: "limit", reason: "小红书提示：操作频繁" });
  assert.equal(page.clicks, 1);
});
test("[点赞 page] 赞上了但紧接着弹出验证：算赞上了，同时带回 block", async (t) => {
  const page = likePage({ toast: "请完成验证后继续" });
  const r = await run(t, NOTE, HIM);
  assert.equal(r.ok, true);
  assert.deepEqual(r.block, { kind: "verify", reason: "小红书要求安全验证：请完成验证" });
  assert.equal(page.clicks, 1);
});
test("[点赞 rules] 点哪篇：来源帖子 → 来源帖子看不到了就点主页上第一篇不置顶的 → 都没有就不点", () => {
  const src = { keyword: "k", noteId: "n1", noteToken: "t1", noteTitle: "来源帖子" };
  const notes = [{ id: "p0", token: "tp0", title: "置顶", sticky: true }, { id: "p1", token: "tp1", title: "最新一篇", sticky: false }];
  assert.deepEqual(likeTarget({ source: src, profile: { notes } }), { noteId: "n1", token: "t1", title: "来源帖子", from: "source" });
  assert.deepEqual(likeTarget({ source: src, sourceNote: { gone: true }, profile: { notes } }), { noteId: "p1", token: "tp1", title: "最新一篇", from: "profile" });
  assert.deepEqual(likeTarget({ source: src, sourceNote: { title: "t", desc: "正文" } }).noteId, "n1", "读过正文的来源帖子照样点");
  assert.equal(likeTarget({ source: src, sourceNote: { gone: true }, profile: { notes: [notes[0]] } }), null, "只有置顶的：不点");
  assert.equal(likeTarget({}), null);
  assert.equal(needsLike({}), true);
  for (const state of ["liked", "already", "unknown", "failed", "gone", "skipped"]) assert.equal(needsLike({ like: { state } }), false, `${state}：不再点`);
});
test("[点赞 设置] 默认开启、每天 30 次；老设置里没有这一项也是开启；12-03 起不再写死最多 30，填多少就是多少", () => {
  assert.equal(DEFAULT_SETTINGS.like.enabled, true);
  const old = normalizeSettings({ ...DEFAULT_SETTINGS, like: void 0, limits: { greetPerDay: 20 } });
  assert.equal(old.like.enabled, true, "升级前存的设置：按默认开启");
  assert.equal(old.limits.likePerDay, 30);
  assert.equal(normalizeSettings({ like: { enabled: false } }).like.enabled, false, "关掉以后保存得住");
  assert.equal(normalizeSettings({ limits: { likePerDay: 100 } }).limits.likePerDay, 100, "填 100 就是 100");
  assert.equal(normalizeSettings({ limits: { likePerDay: 10 ** 9 } }).limits.likePerDay, DAILY_MAX);
  const s = normalizeSettings({ limits: { likePerDay: 2 } });
  assert.equal(quotaLeft("like", { like: 1 }, s), 1);
  assert.equal(quotaLeft("like", { like: 5 }, s), 0);
});
