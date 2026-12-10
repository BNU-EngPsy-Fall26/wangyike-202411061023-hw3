/* 本地调试检索：node tools/debug_retrieval.js "你的问题"
 * 用最小 window 桩模拟浏览器，把检索结果和 debug 打出来。
 */
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");

global.window = {};
function load(f) {
  const code = fs.readFileSync(path.join(root, f), "utf8");
  const fn = new Function("window", code + "\n;return window;");
  return fn(global.window);
}
load("knowledge/lectures.js");
load("knowledge/keywords.js");
load("retrieval.js");

const R = global.window.Retrieval;
const q = process.argv.slice(2).join(" ") || "同样一组数据，为什么条形图比饼图好读？";
const hit = R.search(q, { explain: true });
console.log("Q:", q);
console.log("debug:", JSON.stringify(hit.debug, null, 2));
console.log("weeks:", hit.weeks.map(w => w.w + " " + w.score.toFixed(2)).join(", "), "| loose:", !!hit.loose);
console.log("cites:", R.citeLine(hit));
hit.pages.forEach(p => console.log("---", p.w, "p" + p.p, p.t, "\n" + p.x.slice(0, 200)));

// 额外：直接查讲义里有没有"条形图/饼图"
const pages = global.window.LECTURE_PAGES || [];
const keys = ["条形图", "饼图", "柱状图", "饼状图", "角度", "面积"];
keys.forEach(k => {
  const hits = pages.filter(p => (p.t + p.x).indexOf(k) >= 0);
  console.log("\n[" + k + "] 命中 " + hits.length + " 页:", hits.slice(0, 12).map(p => p.w + "p" + p.p).join(" "));
});
