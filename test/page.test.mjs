import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pageReadSearchNotes, pageSearchState, pageReadProfile, pageReadNote, pageDetectBlock } from "../extension/lib/page.js";
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const ref = (v) => ({ _value: v });
function setPage({ url, state, bodyText = "", tags = [] }) {
  const u = new URL(url);
  globalThis.location = { href: url, pathname: u.pathname };
  globalThis.window = { __INITIAL_STATE__: state };
  globalThis.document = {
    body: { innerText: bodyText },
    querySelectorAll: (sel) => sel === ".user-tags .tag-item" ? tags.map((t) => ({ innerText: t })) : []
  };
  globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
}
test("搜索结果：只取帖子，带作者 token", () => {
  const f = fixture("search-state.json");
  setPage({ url: "https://www.xiaohongshu.com/search_result?keyword=x", state: { search: { feeds: ref(f.feeds), searchContext: ref(f.searchContext), activeFilters: ref(f.activeFilters), hasMore: ref(true) } } });
  const notes = pageReadSearchNotes();
  assert.ok(notes.length >= 8);
  for (const n of notes) {
    assert.match(n.noteId, /^[0-9a-f]{24}$/);
    assert.match(n.userId, /^[0-9a-f]{24}$/);
    assert.ok(n.userToken && n.noteToken, "要有 xsec_token");
  }
  assert.equal(notes.some((n) => n.timeText), true);
  const st = pageSearchState(f.searchContext.keyword);
  assert.equal(st.ready, true);
  assert.equal(st.sortedNewest, true);
  assert.equal(pageSearchState("另一个关键词").notReady, true);
});
test("用户主页：资料和帖子标题", () => {
  const f = fixture("profile-state.json");
  const uid = new URL(f.url).pathname.split("/").pop();
  setPage({ url: f.url, state: { user: { loggedIn: ref(true), userPageData: ref(f.userPageData), notes: ref(f.notes) } }, tags: ["24岁", "广东深圳"] });
  const r = pageReadProfile(uid);
  assert.equal(r.ok, true);
  assert.equal(r.profile.nickname, "测试用户");
  assert.equal(r.profile.ipLocation, "广东");
  assert.ok(r.profile.notes.length > 0);
  assert.ok(r.profile.notes.every((n) => n.id && n.token));
  assert.deepEqual(r.profile.tags, ["24岁", "广东深圳"]);
  assert.ok(r.profile.fans != null && r.profile.follows != null);
  assert.equal(pageReadProfile("000000000000000000000000").notReady, true);
});
test("用户主页：不可用", () => {
  setPage({ url: "https://www.xiaohongshu.com/user/profile/abc", state: { user: { userPageData: ref({ result: { success: false, message: "用户不存在" } }) } } });
  assert.deepEqual(pageReadProfile("abc"), { ok: false, gone: true, reason: "用户不存在" });
});
test("帖子详情：正文和话题", () => {
  const f = fixture("note-state.json");
  const id = f.currentNoteId;
  setPage({ url: f.url, state: { note: { noteDetailMap: ref(f.noteDetailMap) } } });
  const r = pageReadNote(id);
  assert.equal(r.ok, true);
  assert.match(r.note.desc, /CAD/);
  assert.ok(r.note.tags.includes("室内设计"));
  assert.equal(typeof r.note.time, "number");
  assert.equal(pageReadNote("000000000000000000000000").notReady, true);
  setPage({ url: "https://www.xiaohongshu.com/explore/x", state: { note: { noteDetailMap: ref({}) } }, bodyText: "当前笔记暂时无法浏览" });
  assert.equal(pageReadNote("x").gone, true);
});
test("拦截检测：登录失效、验证码页面；帖子正文里的字不误判", () => {
  setPage({ url: "https://www.xiaohongshu.com/website-login/captcha?redirectPath=x", state: {} });
  assert.equal(pageDetectBlock(false).kind, "verify");
  setPage({ url: "https://www.xiaohongshu.com/explore", state: { user: { loggedIn: ref(false) } } });
  assert.equal(pageDetectBlock(false).kind, "login");
  setPage({ url: "https://www.xiaohongshu.com/explore/x", state: { user: { loggedIn: ref(true) } }, bodyText: "吐槽：小红书老是提示操作频繁，请稍后再试" });
  assert.equal(pageDetectBlock(false), null);
  assert.equal(pageDetectBlock(true).kind, "limit");
});
