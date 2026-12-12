/* ===== 作业三配置（公开信息，可以提交到 GitHub）=====
 * ⚠ 本文件只能放「项目码」。下载密钥、任何 API key 都不能写进前端代码。
 *    大模型调用全部经课程代理 LAB/api/hw3/chat，由服务器用老师的 key 调用 DeepSeek。
 *
 * 【你要做的】
 *   1. 到 https://attention-lab-production.up.railway.app/hw3 登录（与实验室同一学号）
 *   2. 创建一个项目，得到 6 位项目码（如 ABC234）
 *   3. 把下面的 PROJECT 改成你的项目码，即可双击 index.html 对话、打开 eval.html 评测
 *
 * VERSION：调试时写 dev；正式测试第一版用 v1，改进后用 v2。服务器按版本分开记日志。
 */
window.APP_CONFIG = {
  LAB: "https://attention-lab-production.up.railway.app", // 课程大模型代理所在服务器
  PROJECT: "EJF3PD",                 // ← 已填：/hw3 页面创建的 6 位项目码
  VERSION: "v2",                     // dev / v1 / v2（v1 基线见 git tag v1-baseline）

  TEMPERATURE: 0.3,                  // 0–1.5，越低越稳定；知识题建议 0.2–0.5
  MAX_TOKENS: 1000,                  // 兜底上限；实际按需分：短答 500（正文 ≤200 字）/ 长答 1000
  KEEP_TURNS: 6,                     // 多轮只发最近 N 轮（记忆窗口）
  REQUEST_TIMEOUT_MS: 30000,         // 前端超时（毫秒）

  SHOW_CITATIONS: true,              // 是否在回答下方显示课件出处
  APP_NAME: "小因 · 工程心理学学习智能体"
};

// 兼容官方起步模板里 window.CONFIG 的写法（若以后直接套用官方脚本也不会报错）
window.CONFIG = window.APP_CONFIG;
