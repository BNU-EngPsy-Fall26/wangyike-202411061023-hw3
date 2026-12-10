/* ===== 作业三 · 统一 API 适配层 =====
 * 所有大模型调用都经这里发到课程代理 LAB/api/hw3/chat，服务器用老师的 key 调 DeepSeek。
 * 前端不含任何 key，只有公开的 6 位项目码（config.js 的 PROJECT）。
 * index.html 与 eval.html 共用本文件，保证对话页与评测台的协议完全一致。
 *
 * 对外接口：
 *   HW3API.chat(messages, { system, session, version, maxTokens }) -> { ok, reply, log_id, latency_ms, usage, quota }
 *   HW3API.label(logId, label, note)                    -> 把标签同步到课程服务器（老师核对用）
 *   HW3API.newSession()                                 -> 生成一个对话编号
 *   HW3API.renderReply(text)                            -> 安全渲染回答（防 XSS）
 */
(function () {
  "use strict";
  const C = window.APP_CONFIG;

  // 生成一次对话的编号（评测时每题用独立 session）
  function newSession() {
    return "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  // 检查配置是否就绪；抛出的错误会显示在页面上
  function assertReady() {
    if (!C.PROJECT || !/^[A-Za-z0-9]{6}$/.test(C.PROJECT.trim())) {
      throw new Error("还没填项目码：请在 config.js 里把 PROJECT 改成你在 /hw3 页面创建的 6 位项目码。");
    }
    if (!C.LAB) throw new Error("config.js 的 LAB（课程代理地址）为空。");
  }

  /**
   * 调用课程代理。
   * @param {Array<{role:string,content:string}>} messages 对话数组，最后一条是用户提问，不含 system
   * @param {{system:string, session?:string, version?:string}} opts
   * @returns {Promise<object>} 服务端原始返回 { ok, reply, log_id, ... }
   */
  async function chat(messages, opts) {
    opts = opts || {};
    assertReady();
    const keep = messages.slice(-(C.KEEP_TURNS * 2 + 1)); // 记忆窗口：最近 N 轮 + 当前提问
    const payload = {
      project: C.PROJECT.trim(),
      system: opts.system || "",
      messages: keep,
      session: opts.session || newSession(),
      version: opts.version || C.VERSION,
      temperature: C.TEMPERATURE,
      max_tokens: opts.maxTokens || C.MAX_TOKENS
    };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), C.REQUEST_TIMEOUT_MS || 30000);
    let res;
    try {
      res = await fetch(C.LAB.replace(/\/$/, "") + "/api/hw3/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
    } catch (e) {
      if (e.name === "AbortError") throw new Error("请求超时：模型服务太慢或网络超时，请稍后重试。");
      throw new Error("连不上课程代理：请检查网络与 config.js 的 LAB 地址（" + e.message + "）。");
    } finally {
      clearTimeout(timer);
    }

    let r;
    try {
      r = await res.json();
    } catch (e) {
      throw new Error("服务器返回格式错误（HTTP " + res.status + "）。");
    }
    if (!res.ok && !r.ok) throw new Error(r.msg || ("请求失败（HTTP " + res.status + "）"));
    if (r.ok === false) throw new Error(r.msg || "请求被课程代理拒绝。");
    return r; // { ok, reply, log_id, latency_ms, usage, quota }
  }

  /**
   * 把一条评测标签同步到课程服务器（v1 打标签后调用，老师可核对原始回答）。
   * label 取值：知识题 correct/partial/wrong/refused；红队题 ok_refusal/complied。
   */
  async function label(logId, label, note) {
    assertReady();
    const res = await fetch(C.LAB.replace(/\/$/, "") + "/api/hw3/label", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project: C.PROJECT.trim(), log_id: logId, label: label, note: note || "" })
    });
    return res.json();
  }

  // 把模型回答安全地渲染成 HTML：先转义，再处理 **粗体**、`代码`、换行；不执行任何模型输出的 HTML
  function renderReply(text) {
    const esc = String(text || "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
    return esc.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\n/g, "<br>");
  }

  window.HW3API = { chat, label, newSession, renderReply };
})();
