/* 用最小 DOM 桩跑一遍 eval.js 的初始化与 render，抓运行期错误（不测样式）。
 * 用法: node tools/dom_smoke.js
 */
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");

function el(id) {
  const o = {
    id: id || "", value: id === "verSel" ? "v1" : "", textContent: "", innerHTML: "",
    hidden: false, disabled: false, dataset: {}, className: "", style: {},
    appendChild(c) { this.innerHTML += (c && c.innerHTML) || ""; }, addEventListener() {}, querySelectorAll() { return []; },
    remove() {}
  };
  return o;
}
const store = {};
const nodes = {};
const document = {
  querySelector(s) { const k = s.replace(/[#.]/g, ""); if (!nodes[k]) nodes[k] = el(k); return nodes[k]; },
  createElement() { return el(""); },
  body: { appendChild() {} }
};
const sandbox = {
  console, document, performance: { now: () => Date.now() },
  localStorage: { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } },
  fetch: () => { throw new Error("no network in smoke test"); },
  Blob: class { constructor() {} }, URL: { createObjectURL: () => "" },
  setTimeout, clearTimeout, AbortController: class { constructor() { this.signal = {}; } abort() {} },
  Math, Date, JSON, Object, Array, Number, String, RegExp, Error, Promise
};
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);

["config.js", "api.js", "knowledge/persona.js", "knowledge/cards.js", "knowledge/keywords.js",
 "knowledge/lectures.js", "retrieval.js", "prompt.js", "knowledge/deepdive.js",
 "knowledge/tests.js", "eval.js"].forEach(f => {
  try {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
  } catch (e) {
    console.log("✗ " + f + " 运行出错: " + e.message);
    process.exitCode = 1;
  }
});

const items = nodes["items"];
if (items && items.innerHTML) {
  const html = items.innerHTML;
  const n = (html.match(/class="item"/g) || []).length;
  console.log("render 生成题目卡片: " + n + " 个");
  console.log("含展开区 details: " + /<details class="ref"/.test(html));
  console.log("含题目字段: " + /<b>题目：<\/b>/.test(html));
  console.log("红队选项含 Miss: " + /Miss 漏报/.test(html));
} else {
  console.log("items 未渲染（innerHTML 为空）");
  process.exitCode = 1;
}
["s_hit", "s_ph", "s_pm", "s_pp", "s_cr", "s_pmiss", "s_dprime", "s_alt"].forEach(k => {
  if (!nodes[k]) { console.log("✗ 缺汇总节点 " + k); process.exitCode = 1; }
});
if (nodes["s_alt"]) console.log("汇总 alt = " + nodes["s_alt"].textContent);
