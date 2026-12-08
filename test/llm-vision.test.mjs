import { test } from "node:test";
import assert from "node:assert/strict";
import { chat, thinkingParam, stripImages } from "../extension/lib/llm.js";
const DS = "https://api.deepseek.com/v1";
test("[AI] 思考模式：deepseek-flash 等新模型默认关掉，技术参数打开才开；旧名字 deepseek-chat 和别家接口不传", () => {
  assert.deepEqual(thinkingParam({ baseUrl: DS, model: "deepseek-flash" }), { type: "disabled" });
  assert.deepEqual(thinkingParam({ baseUrl: "https://api.deepseek.com", model: "deepseek-v4-pro" }, true), { type: "enabled" });
  assert.equal(thinkingParam({ baseUrl: DS, model: "deepseek-chat" }), null);
  assert.equal(thinkingParam({ baseUrl: DS, model: "deepseek-reasoner" }), null);
  assert.equal(thinkingParam({ baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:32b" }), null);
});
const IMG_MSGS = [
  { role: "system", content: "只输出 JSON" },
  { role: "user", content: [{ type: "text", text: "对方：[图片1]" }, { type: "image_url", image_url: { url: "https://msg-img.xhscdn.com/a.jpg" } }] }
];
const okJson = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { headers: { "content-type": "application/json" } });
test("[AI] 去掉图片：数组内容只留文字（文字里有「[图片1]」占位）", () => {
  assert.deepEqual(stripImages(IMG_MSGS), [{ role: "system", content: "只输出 JSON" }, { role: "user", content: "对方：[图片1]" }]);
});
test("[AI] 请求里带上 thinking；带图片被拒（400）时去掉图片再试一次，第二次只发文字", async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1) return new Response('{"error":{"message":"image input is not supported by this model"}}', { status: 400 });
    return okJson('{"ok":true}');
  };
  const out = await chat({ baseUrl: DS, model: "deepseek-flash", apiKey: "k" }, IMG_MSGS, { fetchImpl, json: true });
  assert.equal(out.text, '{"ok":true}');
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0].thinking, { type: "disabled" });
  assert.ok(Array.isArray(bodies[0].messages[1].content), "第一次带着图片");
  assert.equal(typeof bodies[1].messages[1].content, "string", "第二次只有文字");
  assert.deepEqual(bodies[1].thinking, { type: "disabled" });
});
test("[AI] 没带图片的 400 不重试（照旧报错）", async () => {
  let n = 0;
  const fetchImpl = async () => {
    n++;
    return new Response('{"error":{"message":"bad model"}}', { status: 400 });
  };
  await assert.rejects(chat({ baseUrl: DS, model: "x", apiKey: "k" }, [{ role: "user", content: "hi" }], { fetchImpl }), /400/);
  assert.equal(n, 1);
});
