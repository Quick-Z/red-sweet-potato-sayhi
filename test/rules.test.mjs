import { test } from "node:test";
import assert from "node:assert/strict";
import { inWorkHours, nextWorkStart, quotaLeft, checkOutbound, contactTokens, redlineHits, canSendOpener } from "../extension/lib/rules.js";
import { normalizeSettings } from "../extension/lib/util.js";
const at = (h, m = 0) => new Date(2026, 10, 25, h, m);
test("工作时间：普通时段和跨午夜", () => {
  const wh = { start: "09:30", end: "21:00" };
  assert.equal(inWorkHours(at(9, 29), wh), false);
  assert.equal(inWorkHours(at(9, 30), wh), true);
  assert.equal(inWorkHours(at(20, 59), wh), true);
  assert.equal(inWorkHours(at(21, 0), wh), false);
  const night = { start: "20:00", end: "02:00" };
  assert.equal(inWorkHours(at(23), night), true);
  assert.equal(inWorkHours(at(1, 59), night), true);
  assert.equal(inWorkHours(at(2), night), false);
  assert.equal(inWorkHours(at(3), { start: "00:00", end: "00:00" }), true);
});
test("下一个工作时段开始时间", () => {
  const wh = { start: "09:30", end: "21:00" };
  assert.deepEqual(nextWorkStart(at(7), wh), at(9, 30));
  assert.deepEqual(nextWorkStart(at(22), wh), new Date(2026, 10, 26, 9, 30));
  assert.deepEqual(nextWorkStart(at(12), wh), at(12));
});
test("每日上限", () => {
  const s = normalizeSettings({ limits: { profilePerDay: 3, searchPerDay: 0 } });
  assert.equal(quotaLeft("profile", { profile: 1 }, s), 2);
  assert.equal(quotaLeft("profile", { profile: 5 }, s), 0);
  assert.equal(quotaLeft("profile", void 0, s), 3);
  assert.equal(quotaLeft("search", {}, s), 0);
});
test("外发文字：站外联系方式、链接、长数字、禁用词、长度", () => {
  const recruit = "你好，看到你分享的全屋定制作品很有想法，我们佛山这边在招家居设计师，有兴趣聊聊吗？";
  const guarded = checkOutbound(recruit, { kind: "opener" });
  assert.equal(guarded.ok, false, "招聘内容不自动发送，应转人工确认");
  assert.match(guarded.problems.join(), /招聘/);
  assert.equal(checkOutbound(recruit, { kind: "opener", recruitGuard: false }).ok, true, "关掉招聘确认后可以发");
  const bad = [
    "方便加个微信吗，我们详细聊聊这个岗位的情况",
    "可以加我vx：abc123，我们详细聊聊这个岗位",
    "我的电话是一三八一二三四五六七八，欢迎联系我们",
    "联系方式 138 1234 5678，欢迎来电咨询岗位情况",
    "岗位详情见 https://example.com/job 欢迎投递简历",
    "欢迎投递简历到 hr@example.com，期待你的加入",
    "扫码关注我们的公众号了解更多岗位信息，谢谢"
  ];
  for (const t of bad) assert.equal(checkOutbound(t, { kind: "opener" }).ok, false, t);
  assert.equal(checkOutbound("好", { kind: "opener" }).ok, true, "只发一句问候也允许");
  assert.match(checkOutbound("", { kind: "opener" }).problems[0], /内容为空/);
  assert.match(checkOutbound("啊".repeat(151), { kind: "opener" }).problems.join(), /太长/);
  assert.deepEqual(checkOutbound("这个岗位包吃住，欢迎来聊聊具体情况哦", { kind: "opener", bannedWords: ["包吃住"], recruitGuard: false }).problems, ["包含禁用词「包吃住」"]);
  assert.equal(checkOutbound("好的", { kind: "reply" }).ok, true);
});
test("外发文字：微信号的各种变体都拦下，用户需求里的号也不能发", () => {
  const bad = [
    "V",
    "V：abc12345",
    "v abc12345",
    "微 信 abc12345",
    "薇：abc12345",
    "威：abc12345",
    "加个V详聊",
    "加个vx：abc12345",
    "weixin: abc12345",
    "WhatsApp: abc12345",
    "网站上有详细介绍",
    "可以看看我们网站",
    "主页有联系方式",
    "后台截图发我",
    "地址是 abc点com"
  ];
  for (const t of bad) {
    const r = checkOutbound(t, { kind: "reply" });
    assert.equal(r.ok, false, `应该拦下：${t}`);
  }
  const tokens = contactTokens("可以加微信 abc12345 聊，或者 V：xyz98765");
  assert.ok(tokens.includes("abc12345"), tokens.join());
  assert.ok(tokens.includes("xyz98765"), tokens.join());
  const r = checkOutbound("abc12345", { kind: "reply", bannedWords: tokens });
  assert.equal(r.ok, false, "AI 只发微信号本身也要拦");
  for (const t of ["你好", "你的vlog拍得真好", "这只企鹅好可爱", "手机上看的"]) {
    assert.equal(checkOutbound(t, { kind: "reply" }).ok, true, `正常聊天不该误伤：${t}`);
  }
});
test("页面提示：需求里出现红线词时能识别出来", () => {
  assert.ok(redlineHits("加微信 abc12345 聊").some((x) => /微信/.test(x.why)));
  assert.ok(redlineHits("招聘海外社媒运营，薪资 10k").some((x) => /招聘/.test(x.why)));
  assert.ok(redlineHits("可以看看我们网站").some((x) => /网站|导流/.test(x.why)));
  assert.deepEqual(redlineHits("找喜欢设计的人，简单打个招呼"), []);
});
test("只发一条：已发出、发送中、结果不确定都不能再发", () => {
  const c = { userId: "u1" };
  assert.equal(canSendOpener(c, []).ok, true);
  assert.equal(canSendOpener(c, [{ userId: "u1", direction: "out", sendState: "failed" }]).ok, true);
  assert.equal(canSendOpener(c, [{ userId: "u2", direction: "out", sendState: "sent" }]).ok, true);
  for (const s of ["sending", "sent", "unknown"]) {
    assert.equal(canSendOpener(c, [{ userId: "u1", direction: "out", sendState: s }]).ok, false, s);
  }
  assert.equal(canSendOpener(c, [{ userId: "u1", direction: "in" }]).ok, false);
  assert.equal(canSendOpener({ userId: "u1", greetedAt: 1 }, []).ok, false);
});
test("外发文字：小红书私信里的站外导流、营销说法都拦下（开场白和回复都一样）", () => {
  const cases = [
    ["提到了微信", ["加个绿泡泡吧", "我的卫星号发你", "方便加v详聊", "+v了解一下", "v我50"]],
    ["让对方加好友或私下联系", ["有兴趣可以私我", "感兴趣的话私信我", "想了解就戳我", "有空滴滴我", "有空dd我"]],
    ["提到了联系方式", ["留个联系方式吧", "发下你的联系方式", "方便的话怎么联系你"]],
    ["提到了电话", ["你手机号多少"]],
    ["提到了 QQ", ["你企鹅号多少"]],
    ["引导到站外或提到其他平台", ["我们在B站", "我们在b站也有号", "哔哩哔哩搜我们", "微博关注一下", "闲鱼上也有", "我们淘宝店有", "拼多多同款"]],
    ["拉群", ["拉你进群", "欢迎进群", "回头拉你进来", "欢迎加群", "回头拉群通知你", "加群聊聊", "我们有个粉丝群", "建个群聊一起交流"]],
    ["营销或诱导用语", ["兼职赚钱", "有个兼职机会", "带你一起赚钱", "日结工资", "下单返现", "返利很高", "佣金很高", "在家刷单", "免费领取", "欢迎加盟", "招代理", "送你优惠券"]]
  ];
  for (const [why, texts] of cases) {
    for (const t of texts) {
      for (const kind of ["opener", "reply"]) {
        const r = checkOutbound(t, { kind });
        assert.equal(r.ok, false, `${kind}：「${t}」应该被拦下`);
        assert.ok(r.problems.some((p) => p === why || p.startsWith(`${why}（「`)), `${kind}：「${t}」的原因应该是「${why}」，实际：${r.problems.join("；")}`);
      }
    }
  }
});
test("外发文字：正常聊天不误伤（「手机」「企鹅」单独出现不拦）", () => {
  const normal = [
    "你好",
    "手机上看的",
    "这只企鹅好可爱",
    "最近在追什么番",
    "画风好好看",
    "我也是用手机拍的",
    "周末去动物园看了企鹅",
    "你的vlog拍得真好",
    "看到你分享的插画了，配色好舒服",
    "在的，有什么事吗"
  ];
  for (const t of normal) {
    for (const kind of ["opener", "reply"]) {
      const r = checkOutbound(t, { kind });
      assert.equal(r.ok, true, `${kind}：「${t}」不该被拦：${r.problems.join("；")}`);
    }
  }
});

test("外发文字：实测绕过样例全部拦下（不可见字符、繁简、形近、emoji 夹杂）", () => {
  const bypass = [
    "威❤️信",
    "薇💚️信",
    "V✖️",
    "微\u2062信",
    "v\u2061x",
    "私\u00AD我",
    "私訊我",
    "聯繫我",
    "公眾號",
    "嶶信",
    "加❤️V",
    "薇 ❤️ 信",
    "全网最低价",
    "9块9包邮",
    "原价999现在只要99",
    "免费送资料",
    "点我头像",
    "留个v",
    "咸鱼号",
    "加小红书号"
  ];
  for (const t of bypass) {
    for (const kind of ["opener", "reply"]) {
      const r = checkOutbound(t, { kind });
      assert.equal(r.ok, false, `${kind}：「${t}」应该被拦下`);
    }
  }
});

test("外发文字：价格诱导、极限词在开场白、回复、评论里都拦", () => {
  const bad = ["全网最低价", "9块9包邮", "原价999现在只要99", "免费送资料", "100%有效", "绝对靠谱", "最好的选择", "排名第一", "顶级团队"];
  for (const t of bad) {
    for (const kind of ["opener", "reply", "comment"]) {
      const text = kind === "comment" ? `这个真的很适合你，${t}，可以看看` : t;
      const r = checkOutbound(text, { kind });
      assert.equal(r.ok, false, `${kind}：「${text}」应该被拦下`);
    }
  }
});

test("私信提到招聘：默认不自动发送，关掉开关后放行", () => {
  const texts = ["我们在招设计师，有兴趣吗", "诚聘运营，薪资面议", "方便发一下简历吗", "这边有内推机会"];
  for (const t of texts) {
    for (const kind of ["opener", "reply"]) {
      const r = checkOutbound(t, { kind });
      assert.equal(r.ok, false, `${kind}：「${t}」应该转人工确认`);
      assert.match(r.problems.join(), /招聘/);
      assert.equal(checkOutbound(t, { kind, recruitGuard: false }).ok, true, `${kind}：「${t}」关掉招聘确认后应该放行`);
    }
  }
});
