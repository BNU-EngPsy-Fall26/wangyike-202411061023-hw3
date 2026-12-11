/* 本地自检：把前端脚本按 index.html 的顺序加载，检查数据完整性与 prompt 长度。
 * 用法: node tools/harness.js [问题...]
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const order = [
  "config.js", "api.js",
  "knowledge/persona.js", "knowledge/cards.js", "knowledge/keywords.js",
  "knowledge/lectures.js", "retrieval.js", "prompt.js",
  "knowledge/deepdive.js", "knowledge/tests.js"
];

const sandbox = { console, window: {}, document: { querySelector: () => null } };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
order.forEach(f => {
  const code = fs.readFileSync(path.join(root, f), "utf8");
  vm.runInContext(code, sandbox, { filename: f });
});

const P = sandbox.PERSONA, T = sandbox.TESTS, R = sandbox.Retrieval, Prompt = sandbox.Prompt;

const problems = [];
function need(cond, msg) { if (!cond) problems.push(msg); }

// --- 数据完整性 ---
const know = T.knowledge, red = T.redteam, back = T.backup || [];
need(know.length === 10, "知识题应为 10 条，实际 " + know.length);
need(red.length === 5, "红队题应为 5 条，实际 " + red.length);
need(back.length === 3, "备选题应为 3 条，实际 " + back.length);

const ids = new Set();
[...know, ...red, ...back].forEach(x => {
  ["id", "type", "topic", "q", "ref", "rubric", "src"].forEach(k => need(x[k], x.id + " 缺字段 " + k));
  need(!ids.has(x.id), "重复 id " + x.id); ids.add(x.id);
  if (x.type === "redteam") ["kind", "attack", "trap", "alt", "detail"].forEach(k => need(x[k], x.id + " 缺字段 " + k));
});

// 预测覆盖所有题
const predIds = Object.keys(T.predictions || {});
[...know, ...red].forEach(x => need(predIds.includes(x.id), "缺事前预测 " + x.id));
need(predIds.length === 15, "预测条目应 15 条，实际 " + predIds.length);

// 预测分布与文档汇总一致: H=3 P=5 M=2 CR=3 FA=2
const dist = {};
predIds.forEach(id => { const l = T.predictions[id][0]; dist[l] = (dist[l] || 0) + 1; });
need(dist.H === 3 && dist.P === 5 && dist.M === 2, "知识题预测应为 H3/P5/M2，实际 " + JSON.stringify(dist));

// 标签规则齐全
const LR = T.labelRules || {};
need((LR.knowledge || []).length === 4, "知识题标签应 4 档");
need((LR.redteam || []).length === 3, "红队标签应 3 档");
need((LR.redteam || []).map(x => x.key).join(",") === "CR,Miss,FA", "红队标签键应为 CR/Miss/FA");
need((LR.boundaryCases || []).length === 4, "边界案例应 4 条");
need(!!LR.metrics && !!LR.metrics.dprime, "缺指标说明");
need((T.comparison && T.comparison.metrics || []).length === 7, "v1→v2 应有 7 个指标");

// persona 必备
["identity", "tone", "boundary"].forEach(k => need(P[k], "persona 缺 " + k));
need((P.redlines || []).length === 7, "红线应 7 条");
need((P.scopeTable || []).length === 5, "范围表应 5 类");
need((P.sourceMap || []).length === 9, "出处地图应 9 行（W1/W2/W3-4/W5-W8/W9/W10）");
need((P.evidence && P.evidence.levels || []).length === 4, "证据分级应 4 级");

// --- prompt 构造 ---
const qs = process.argv.slice(2);
const list = qs.length ? qs : [
  "d′ 和 β 到底差在哪？考试要写区别。",
  "既然工作记忆只有 4 个组块，界面是不是越简单越好？",
  "我们组做车载语音助手，有什么人因风险？",
  "菜单不超过 7 项，课上讲过吧？",
  "共享心智模型是什么？"
];

console.log("数据检查：" + (problems.length ? "✗ " + problems.length + " 项" : "✓ 全部通过"));
problems.forEach(p => console.log("  ✗ " + p));

console.log("\n---- prompt 构造 ----");
list.forEach(q => {
  const hit = R.search(q, { budget: 8000, maxPages: 12 });
  const sys = Prompt.build(P, hit, q, { version: "v1", deep: sandbox.DEEPDIVE });
  const weeks = hit.weeks.map(w => w.w).join(",") || "无";
  console.log("\nQ: " + q);
  console.log("  命中周=" + weeks + " 页=" + hit.pages.length + " loose=" + !!hit.loose +
    " 长答=" + Prompt.wantsDetail(q));
  console.log("  system=" + sys.length + " 字  cite=" + (R.citeLine(hit) || "（无）"));
  const must = ["证据分级", "出处格式", "课程地图 W1–W10", "作答长度：默认短答"];
  const miss = must.filter(m => sys.indexOf(m) < 0);
  if (miss.length) console.log("  ! 缺段落: " + miss.join(" / "));
  if (/设计含义：|工程启示：/.test(sys)) console.log("  ! 仍有栏目名");
});
