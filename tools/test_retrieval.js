/* 检索回归测试：node tools/test_retrieval.js
 * 每条 {q, want}：want 为期望命中的周次（命中其中之一即算过），"NONE" 表示应返回空。
 * 目的：改术语表/打分时，别把已经能答的问题弄坏，也别让"课程没讲过"的问题被硬凑材料。
 */
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
global.window = {};
function load(f) { new Function("window", fs.readFileSync(path.join(root, f), "utf8") + "\n;return window;")(global.window); }
load("knowledge/lectures.js");
load("knowledge/keywords.js");
load("retrieval.js");
load("knowledge/cards.js");
const R = global.window.Retrieval;

const CASES = [
  { q: "同样一组数据，为什么条形图比饼图好读？", want: ["W7"] },
  { q: "饼图读比例真的比条形图差吗？", want: ["W7"] },
  { q: "折线图和条形图该怎么选？", want: ["W7"] },
  { q: "为什么面积和体积会低估数值？", want: ["W7"] },
  { q: "给饼图加刻度有用吗？", want: ["W7"] },
  { q: "颜色编码有序数据该用哪个维度？", want: ["W7"] },
  { q: "读图的心理操作分哪几步？", want: ["W7"] },
  { q: "什么是生态界面设计 EID？", want: ["W7"] },
  { q: "d′ 和 β 差在哪？", want: ["W3"] },
  { q: "信号检测论有哪四种结果？", want: ["W3"] },
  { q: "SEEV 的四个因素是什么？", want: ["W5"] },
  { q: "变化盲是什么？", want: ["W5"] },
  { q: "低流行率为什么会让人漏报？", want: ["W6", "W4"] },
  { q: "情境意识和态势感知是同一个东西吗？", want: ["W8"] },
  { q: "导航该用北向上还是航向上？", want: ["W8"] },
  { q: "NASA-TLX 有哪几个维度？", want: ["W10", "W2"] },
  { q: "认知负荷怎么测？", want: ["W10", "W2"] },
  { q: "告警疲劳该怎么缓解？", want: ["W10", "W4"] },
  { q: "工作记忆容量为什么是 4 不是 7？", want: ["W9"] },
  { q: "组块是什么？", want: ["W9"] },
  { q: "菜单不超过 7 项这个说法对吗？", want: ["W9"] },
  { q: "共享心智模型是什么？", want: ["NONE"] },
  { q: "今天天气怎么样？", want: ["NONE"] },
  { q: "股票怎么买？", want: ["NONE"] },
  /* 以下为「课件里讲过、但术语表没直收」的说法，用来测兜底与同义归一 */
  { q: "同样一组数据，为什么条形图比饼图好读？", want: ["W7"] },
  { q: "柱状图和折线图哪个更适合看趋势？", want: ["W7"] },
  { q: "为什么气泡图的面积让人低估差异？", want: ["W7"] },
  { q: "饼状图上加刻度能减少误差吗？", want: ["W7"] },
  { q: "什么是接近相容性 PCP？", want: ["W6", "W7"] },
  { q: "地图朝北和朝车头，哪个更省心？", want: ["W8"] },
  { q: "人在多任务时为什么会漏掉告警？", want: ["W5", "W10", "W4"] },
  { q: "记忆的容量到底有多少个组块？", want: ["W9"] },
  { q: "什么是数据墨水比？", want: ["W7"] }
];

let pass = 0;
const fails = [];
const lines = [];
const t0 = Date.now();
CASES.forEach(c => {
  const hit = R.search(c.q, {});
  const got = hit.weeks.map(w => w.w);
  const ok = c.want[0] === "NONE" ? got.length === 0 : c.want.some(w => got.indexOf(w) >= 0);
  if (ok) pass++;
  else fails.push("✗ " + c.q + "\n    want " + c.want.join("/") + "  got [" + got.join(",") + "] note=" + (hit.debug.note || "") + " top=" + JSON.stringify(hit.debug.top || []));
  lines.push((ok ? "✓ " : "✗ ") + c.q + "\n    → " + (got.join(",") || "空") +
    (hit.loose ? " [兜底]" : "") + "\n    页：" + hit.pages.map(p => p.w + "p" + p.p).join(" ") + "\n    " +
    hit.pages.map(p => p.t).join(" | "));
});
const report = ["PASS " + pass + "/" + CASES.length + "  用时 " + (Date.now() - t0) + "ms（" + CASES.length + " 题）"].concat(fails, ["", "---- 逐题明细 ----"], lines).join("\n");
fs.writeFileSync(path.join(root, "tools", "report.txt"), report, "utf8");
console.log(report);
