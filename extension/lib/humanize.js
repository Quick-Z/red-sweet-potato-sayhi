const stripRaw = (m) => {
  const s = String(m ?? "");
  return s.replace(/[：:]\s*[[{<].*$/s, "").trim() || s;
};
const rawMsg = (e) => String(e && e.message || e);
const BALANCE = /（402）|余额不足|欠费|insufficient[ _-]?(balance|quota|funds|credit)|balance (is )?(insufficient|not enough|too low)|exceeded your current quota|arrearage/i;
const isBalance = (m) => BALANCE.test(m.replace(/限流或余额不足/g, ""));
function aiWhy(m) {
  m = String(m ?? "");
  if (/^还没填密钥$/.test(m)) return "还没填密钥";
  if (isBalance(m)) return "账户余额不足，充值后再试（DeepSeek 在 platform.deepseek.com 充值）";
  if (/（40[13]）|拒绝访问|密钥不对/.test(m)) return "密钥不对，或者这个账号还没开通";
  if (/（429）/.test(m)) return "用得太快被限制了，或者余额不足。过几分钟再试，或者去充值";
  if (/（404）|模型名不对/.test(m)) return "接口地址或模型名不对";
  if (/（400）|不接受(这个)?请求/.test(m)) return "这个 AI 不接受请求，模型名可能不对";
  if (/没有输出 JSON|JSON 解析/.test(m)) return "AI 没按要求的格式回答。换个模型试试，或者在「更多设置 → 技术参数」里关掉「要求 AI 按固定格式回答」再试";
  if (/连不上|断开/.test(m)) return "连不上这个 AI（检查网络；本机模型要先打开软件）";
  if (/超过 \d+ 秒/.test(m)) return "AI 太久没回应，过一会儿再试";
  if (/还没有配置/.test(m)) return "还没填接口地址和模型名";
  if (/AI 接口出错（5\d\d）|AI 接口报错/.test(m)) return "AI 服务那边出了问题，过一会儿再试";
  return "";
}
const aiText = (m) => aiWhy(m) || stripRaw(m);
const aiErrText = (e) => `✗ 不能用：${aiText(rawMsg(e))}`;
function fsWhy(m) {
  m = String(m ?? "");
  if (/还没有填写飞书|还没有配置飞书/.test(m)) return "还没配好飞书：应用 ID、应用密码、表格链接都要填，填完先保存";
  if (/多维表格链接/.test(m)) return "还没填表格链接，或者链接认不出：要贴多维表格页面浏览器地址栏里的链接";
  if (/连不上飞书/.test(m)) return "连不上飞书，检查一下网络";
  if (/token 失败|app_id|app_secret/.test(m)) return "飞书应用 ID 或密码不对，或者这个应用还没发布（见上面第 1 步）";
  if (/\b(1254302|1254301|91403)\b|RolePermNotAllow|Forbidden|permission denied|no permission/i.test(m)) {
    return "这个应用还没有表格的编辑权限：照上面第 2 步，把应用加到表格里，并给「可编辑」";
  }
  if (/\b(99991672|99991679)\b|Access denied|scope/i.test(m)) {
    return "这个应用还没开通需要的权限：照上面第 1 步开通「多维表格读写」和「以应用身份发消息」，再重新发布应用";
  }
  if (/\b(1254003|1254004|1254040|1254041|91402)\b|NOTEXIST|BaseTokenNotFound|TableIdNotFound/i.test(m)) {
    return "找不到这张表格：检查表格链接对不对";
  }
  if (/\b230002\b|not in (the )?chat|out of the chat/i.test(m)) return "机器人不在这个群里：先把应用的机器人拉进群";
  if (/\b230013\b|availability/i.test(m)) return "这个人不在应用的可用范围里：在飞书开放平台把他加进应用的可用范围，再重新发布应用";
  if (/\b230001\b|receive_id/i.test(m)) return "「通知发到」后面填的不对：检查群 ID / 邮箱 / open_id";
  if (/\b99991400\b|frequency|too many/i.test(m)) return "飞书说操作太频繁，过一会儿再试";
  const code = /飞书接口报错 (-?\d+)/.exec(m);
  if (code) return `飞书那边报错了（错误代码 ${code[1]}），把鼠标停在这里能看到原因`;
  return "";
}
const fsText = (m) => fsWhy(m) || stripRaw(m);
const fsErrText = (e) => `✗ ${fsText(rawMsg(e))}`;
export {
  aiErrText,
  aiText,
  aiWhy,
  fsErrText,
  fsText,
  fsWhy,
  rawMsg,
  stripRaw
};
