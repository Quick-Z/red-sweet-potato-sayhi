import { FIELD_DEFS, candidateFields } from "./feishu.js";
const STATUS_ORDER = [
  "interested",
  "needs_human",
  "chatting",
  "qualified",
  "greet_pending_review",
  "maybe",
  "greeted",
  "no_reply",
  "human_took_over",
  "not_interested",
  "do_not_contact",
  "screened_reject",
  "unavailable",
  "found"
];
const pad = (n) => String(n).padStart(2, "0");
function fmtDateTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const cell = (v) => {
  const s = String(v ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function sortForExport(cands) {
  const rank = (s) => {
    const i = STATUS_ORDER.indexOf(s);
    return i < 0 ? STATUS_ORDER.length : i;
  };
  return [...cands].sort((a, b) => rank(a.status) - rank(b.status) || (b.screen && b.screen.score || 0) - (a.screen && a.screen.score || 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
}
function candidatesCSV(cands, positionName = () => "") {
  const cols = FIELD_DEFS.map((d) => d.name);
  const lines = [cols.map(cell).join(",")];
  for (const c of sortForExport(cands)) {
    const f = candidateFields(c, positionName(c.positionId));
    lines.push(FIELD_DEFS.map((d) => {
      const v = f[d.name];
      if (v == null) return "";
      if (d.type === 15) return cell(v.link);
      if (d.type === 5) return cell(fmtDateTime(v));
      return cell(v);
    }).join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
function textDataUrl(text, mime) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  return `data:${mime};base64,${btoa(bin)}`;
}
export {
  candidatesCSV,
  fmtDateTime,
  sortForExport,
  textDataUrl
};
