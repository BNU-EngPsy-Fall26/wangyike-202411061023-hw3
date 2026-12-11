/* 小因 · 前端逻辑
 * 职责：多轮对话、本地检索知识卡(用于出处+上下文)、调用课程代理 /api/hw3/chat、
 *       等待/出错/隐私提示、新对话、把每轮请求写入 localStorage 供 eval.html 导出。
 * 安全：前端不放任何 key；只调用课程代理。
 */
(function () {
  "use strict";
  const CFG = window.APP_CONFIG;
  // 知识卡（cards.js）现在只作「周概览/出处索引」；答题材料改由 retrieval.js 检索课件页原文
  const CARDS = window.KNOWLEDGE_CARDS || [];
  const PERSONA = window.PERSONA;
  const DEEP = window.DEEPDIVE;

  const $ = (s) => document.querySelector(s);
  const chatEl = $("#chat");
  const inputEl = $("#input");
  const formEl = $("#chatForm");
  const sendBtn = $("#sendBtn");
  const typingEl = $("#typing");
  const welcomeEl = $("#welcome");

  let history = [];          // [{role, content}] 最近 N 轮
  let session = HW3API.newSession();   // 本次对话编号（发给课程代理记日志）
  let sessionLog = [];       // 每条 {id, version, q, answer, cites, ts} 供评测导出

  /* ---------- 初始化 ---------- */
  function init() {
    if (!CFG.PROJECT) { const h = $("#setupHint"); if (h) h.hidden = false; }
    $("#appName").textContent = CFG.APP_NAME;
    $("#verBadge").textContent = CFG.VERSION;
    $("#disclosureText").textContent =
      PERSONA.disclosure.logged + " " + PERSONA.disclosure.fallible + " " + PERSONA.disclosure.scope;
    renderChips();
    bindEvents();
    inputEl.focus();
  }

  function renderChips() {
    // 三个典型任务各给一个入口（T1 概念速查 / T2 深挖追问 / T3 设计迁移），
    // 另加两个最容易被误读的点，让学生一进来就能验证「是不是只会答预设问题」。
    const chips = [
      "d′ 和 β 到底差在哪？考试要写区别。",
      "既然工作记忆只有 4 个组块，界面是不是越简单越好？",
      "我们组做车载语音助手，有什么人因风险？",
      "7±2 和 4±1 到底信哪个？",
      "菜单不超过 7 项，课上讲过吧？"
    ];
    const box = $("#starterChips");
    chips.forEach((c) => {
      const b = document.createElement("button");
      b.className = "chip";
      b.type = "button";
      b.textContent = c;
      b.onclick = () => { inputEl.value = c; formEl.requestSubmit(); };
      box.appendChild(b);
    });
  }

  function bindEvents() {
    formEl.addEventListener("submit", onSubmit);
    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); formEl.requestSubmit(); }
    });
    $("#newChatBtn").addEventListener("click", newChat);
  }

  function newChat() {
    history = [];
    sessionLog = [];
    session = HW3API.newSession();   // 新对话 = 新 session，服务端日志分组
    chatEl.innerHTML = "";
    chatEl.appendChild(welcomeEl);
    welcomeEl.hidden = false;
    inputEl.focus();
  }

  /* ---------- 本地检索：为回答提供出处并注入上下文 ---------- */
  /* ---------- 检索：命中课件「页」原文（实现见 retrieval.js）----------
   * 老做法是在 10 张 200 字的摘要卡上做字符匹配，结果只有 FAQ 原句能命中，
   * 其它问题要么检索不到、要么凑一堆无关卡片。现在改为在 360 张课件页原文上检索，
   * 命中的页整段注入 system prompt，模型就有真材料可展开，而不是靠常识糊。 */
  function retrieve(query) {
    return window.Retrieval.search(query, { budget: 8000, maxPages: 12 });
  }

  function buildSystemPrompt(hit, query) {
    // 统一由 prompt.js 构造，保证对话页与评测台用的是同一套材料与规则
    return window.Prompt.build(PERSONA, hit, query, { version: CFG.VERSION, deep: DEEP });
  }

  /* ---------- 调用课程代理（统一走 api.js，协议见该文件）---------- */
  /* 短答和长答给不同的 max_tokens：短答 500 就够，也让模型没有空间往长里写；
   * 用户明确要展开时才放到 1000（服务端硬上限 2000）。 */
  async function callProxy(system, messages, maxTokens) {
    const r = await HW3API.chat(messages, {
      system: system,
      session: session,
      version: CFG.VERSION,
      maxTokens: maxTokens
    });
    return r.reply;   // 服务端返回 { ok, reply, log_id, ... }
  }

  /* ---------- 渲染 ---------- */
  function addMsg(role, text, cites) {
    welcomeEl.hidden = true;
    const wrap = document.createElement("div");
    wrap.className = "msg " + role;
    const av = document.createElement("div");
    av.className = "avatar";
    av.textContent = role === "user" ? "我" : "因";
    const bub = document.createElement("div");
    bub.className = "bubble";
    bub.textContent = text;
    if (cites && cites.length && CFG.SHOW_CITATIONS) {
      const c = document.createElement("div");
      c.className = "cite";
      const uniq = [];
      cites.forEach(x => { if (!uniq.some(u => u.week === x.week)) uniq.push(x); });
      c.innerHTML = "<b>参考出处（课程课件页）</b><ul>" +
        uniq.slice(0, 4).map(x => `<li>${x.week}：p${x.pages}</li>`).join("") + "</ul>";
      bub.appendChild(c);
    }
    wrap.appendChild(av); wrap.appendChild(bub);
    chatEl.appendChild(wrap);
    chatEl.scrollTop = chatEl.scrollHeight;
    return bub;
  }

  /* ---------- 提交 ---------- */
  function onSubmit(e) {
    e.preventDefault();
    const q = inputEl.value.trim();
    if (!q || sendBtn.disabled) return;
    inputEl.value = "";
    inputEl.style.height = "auto";
    return send(q);
  }

  /* q 用于检索与提示词；display 是气泡里显示的文字。
   * 这里分开，是为了让「展开讲讲」这类按钮能在带上原问题术语命中同一批课件页的同时，
   * 界面上只出现一句自然的追问。 */
  async function send(q, opts) {
    opts = opts || {};
    addMsg("user", opts.display || q);
    sendBtn.disabled = true;
    typingEl.hidden = false;

    const hit = retrieve(q);
    const detail = window.Prompt.wantsDetail(q);
    const system = buildSystemPrompt(hit, q);
    // system 作为独立字段发送；messages 只放对话轮次，最后一条是当前提问
    const messages = history.concat([{ role: "user", content: q }]);

    let answer = "";
    try {
      answer = await callProxy(system, messages, detail ? 1000 : 500);
    } catch (err) {
      answer = "抱歉，这次没能得到回复（" + err.message + "）。\n\n" +
        "请检查：① 是否联网；② config.js 里的 PROJECT 是否已填成你在 /hw3 创建的 6 位项目码；" +
        "③ 今天的调用额度是否用完。若本地双击打开（file://）失败，可改用本地服务器打开。";
      addMsg("bot", answer, null);
      typingEl.hidden = true; sendBtn.disabled = false;
      return;
    }

    const bub = addMsg("bot", answer, hit.cites);
    // 短答之后给一个「展开细节」入口：默认不啰嗦，想深入的人一键就能要到长篇。
    if (!detail) addExpand(bub, q);
    history.push({ role: "user", content: q }, { role: "assistant", content: answer });
    history = history.slice(-CFG.KEEP_TURNS * 2);
    sessionLog.push({ version: CFG.VERSION, q, answer, cites: hit.cites.length, ts: Date.now() });
    try { localStorage.setItem("hw3_session_log", JSON.stringify(sessionLog)); } catch (_) {}
    typingEl.hidden = true;
    sendBtn.disabled = false;
    inputEl.focus();
  }

  /* 「展开细节」按钮：点了就以原问题为检索依据，重跑一次并要求展开 */
  function addExpand(bub, q) {
    const row = document.createElement("div");
    row.className = "followup";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip";
    btn.textContent = "展开讲讲细节";
    btn.onclick = () => {
      row.remove();
      if (sendBtn.disabled) return;
      send(q + " 请详细展开讲透", { display: "请详细展开讲讲" });
    };
    row.appendChild(btn);
    bub.appendChild(row);
    chatEl.scrollTop = chatEl.scrollHeight;
  }

  init();
})();
