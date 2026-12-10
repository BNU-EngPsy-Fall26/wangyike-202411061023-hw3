/* 打印指定页的原文，用于核对讲义里到底怎么写的 */
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
global.window = {};
function load(f) { new Function("window", fs.readFileSync(path.join(root, f), "utf8") + "\n;return window;")(global.window); }
load("knowledge/lectures.js");
const pages = global.window.LECTURE_PAGES;
const want = process.argv.slice(2);
pages.forEach(p => { if (want.indexOf(p.w + "p" + p.p) >= 0) console.log("=== " + p.w + " p" + p.p + " [" + p.t + "]\n" + p.x + "\n"); });
