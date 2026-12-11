/* 端到端试跑：用新的检索 + prompt 组装 system，真打一次课程代理，看看回答质量。
 * 用法：node tools/live_ask.js "问题"
 * 注意：会消耗一次调用额度。
 */
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
global.window = {};
function load(f) { new Function("window", fs.readFileSync(path.join(root, f), "utf8") + "\n;return window;")(global.window); }
["config.js", "knowledge/persona.js", "knowledge/cards.js", "knowledge/deepdive.js",
 "knowledge/lectures.js", "knowledge/keywords.js", "retrieval.js", "prompt.js"].forEach(load);

const CFG = global.window.APP_CONFIG;
const R = global.window.Retrieval;
const q = process.argv.slice(2).join(" ") || "同样一组数据，为什么条形图比饼图好读？";
const hit = R.search(q, { budget: 8000, maxPages: 12 });
const sys = global.window.Prompt.build(global.window.PERSONA, hit, q, { version: CFG.VERSION, deep: global.window.DEEPDIVE });

const body = {
  project: CFG.PROJECT, system: sys,
  messages: [{ role: "user", content: q }],
  session: "dbg-" + Date.now(), version: CFG.VERSION,
  temperature: CFG.TEMPERATURE,
  max_tokens: global.window.Prompt.wantsDetail(q) ? 1000 : 500
};
(async () => {
  const out = [];
  out.push("Q: " + q);
  out.push("命中: " + hit.weeks.map(w => w.w).join(",") + (hit.loose ? " [兜底]" : "") + " | " + R.citeLine(hit));
  out.push("system 长度: " + sys.length);
  try {
    const r = await fetch(CFG.LAB + "/api/hw3/chat", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const j = await r.json();
    out.push("ok=" + j.ok + " latency=" + j.latency_ms + "ms usage=" + JSON.stringify(j.usage || {}));
    out.push("---- 回答 ----");
    out.push(j.reply || j.msg || "(空)");
  } catch (e) {
    out.push("请求失败: " + e.message);
  }
  fs.writeFileSync(path.join(root, "tools", "live.txt"), out.join("\n"), "utf8");
})();
