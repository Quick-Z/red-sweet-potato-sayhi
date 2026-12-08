import { test } from "node:test";
import assert from "node:assert/strict";
import { planMessages, prescreenMessages, screenMessages, openerMessages, replyMessages, positionText } from "../extension/lib/prompts.js";
const pos = { id: "p", name: "找设计师", prompt: "找动漫读者，简单打个招呼就好：每次只说「你好」里的一个。", enabled: true };
const cand = { nickname: "小测", profile: { nickname: "小测", desc: "", notes: [{ title: "我的设计作品" }] } };
const all = (msgs) => msgs.map((m) => m.content).join("\n");
test("[需求] 有一句话需求时，任务名称不发给 AI（想搜索词、标题初筛、判断、开场白、回复）", () => {
  for (const [name, msgs] of [
    ["想搜索词", planMessages(pos)],
    ["标题初筛", prescreenMessages(pos, "kw", [{ title: "设计日常", nickname: "a" }], [])],
    ["主页判断", screenMessages(pos, cand, [])],
    ["开场白", openerMessages(pos, cand, [], [])],
    ["回复", replyMessages(pos, cand, [{ direction: "in", text: "你好" }], 0, 3, [])]
  ]) {
    const t = all(msgs);
    assert.ok(t.includes("找动漫读者"), `${name}：带着需求`);
    assert.ok(!t.includes("找设计师"), `${name}：没带旧的任务名称`);
  }
  assert.match(positionText({ name: "旧版岗位", jd: "做全屋定制" }), /任务的名称：旧版岗位/, "老版本没有一句话需求时，名称照旧带上");
});
test("[需求] 主页判断：和需求毫不相干的判不合适，不能因为「无法确认」判待定；想搜索词只看找什么人", () => {
  const sys = screenMessages(pos, cand, [])[0].content;
  assert.match(sys, /看不到任何和用户要求相关的迹象[^\n]*fit 填 no/);
  assert.match(sys, /不要因为「简介是空的、无法确认」就填 maybe/);
  assert.match(sys, /只有材料里有一些和用户要求相关的迹象[^\n]*才填 maybe/);
  const plan = planMessages(pos)[0].content;
  assert.match(plan, /只看用户想找什么样的人[^\n]*怎么打招呼、怎么聊天[^\n]*不用管/);
  assert.match(plan, /这类人自己发的帖子/);
});
