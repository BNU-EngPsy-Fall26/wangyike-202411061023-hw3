/* 小因 · 前端逻辑
 * 职责：多轮对话、本地检索知识卡(用于出处+上下文)、调用课程代理 /api/hw3/chat、
 *       等待/出错/隐私提示、新对话、把每轮请求写入 localStorage 供 eval.html 导出。
 * 安全：前端不放任何 key；只调用课程代理。
 */
(function () {
  "use strict";
  const CFG = window.APP_CONFIG;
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
    const chips = [
      "7±2 和 4±1 到底信哪个？",
      "工作记忆就是短时记忆换名字吗？",
      "菜单不超过 7 项，课上讲过吧？",
      "车载语音助手有什么人因风险？"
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
  function retrieve(query) {
    const q = query.toLowerCase();
    const scored = CARDS.map((card) => {
      let score = 0;
      const hay = [card.title, card.summary, ...card.points.map(p => p.text), ...(card.faq || [])].join(" ").toLowerCase();
      if (hay.includes(q)) score += 3;
      // 逐字/关键字匹配
      const keys = query.replace(/[，。？！、\s]/g, "").split("");
      keys.forEach((k) => { if (k.length && hay.includes(k.toLowerCase())) score += 0.15; });
      (card.faq || []).forEach((f) => { if (query.includes(f) || f.includes(query)) score += 4; });
      if (DEEP && (query.includes("深挖") || /工作记忆|七|四|组块|7±2|4±1/.test(query))) {
        if (card.id === "W9") score += 2;
      }
      return { card, score };
    }).filter(x => x.score > 0.4).sort((a, b) => b.score - a.score);

    const top = scored.slice(0, 2).map(x => x.card);
    const cites = top.flatMap(c => c.points.slice(0, 3).map(p => ({ week: c.week, text: p.text, source: p.source })));
    return { cards: top, cites };
  }

  function buildSystemPrompt(retrieved) {
    const context = retrieved.cards.map(c =>
      `【${c.week} ${c.title}】${c.summary}\n` + c.points.map(p => `- ${p.text}（出处：${p.source}）`).join("\n")
    ).join("\n\n");
    const deep = (retrieved.cards.some(c => c.id === "W9") && DEEP)
      ? `\n\n【深挖技能 W9·工作记忆】\n` +
        `触发词：${(DEEP.triggers || []).join("、")}\n` +
        `三步流程：${(DEEP.threeStepFlow || []).join(" ")}\n` +
        `高频误读：${(DEEP.misreadTable || []).map(m => m.misread + "→" + m.correct).join("；")}\n` +
        DEEP.skills.map(s => `${s.name}: ${s.steps.join(' / ')}`).join("\n")
      : "";
    const scope = PERSONA.scopeTable
      ? "\n范围处理：" + PERSONA.scopeTable.map(s => `${s.type}=${s.handle}`).join("；")
      : "";
    return [
      PERSONA.identity,
      PERSONA.identityDrift || "",
      PERSONA.tone,
      (PERSONA.toneRules || []).join(" "),
      PERSONA.boundary,
      "红线：" + PERSONA.redlines.join("；"),
      "回答时先给结论，每个知识点末行固定给出处（如「出处：W9 p11–13；Miller (1956)」），最后点一句对设计的含义；不确定就明说“课件这一页没有展开，我不确定”，不要编造；不得以“我是 AI 助手，无法……”开场。",
      scope,
      context ? "\n以下是可能相关的课程知识卡，仅供参考，须判断是否真的相关：\n" + context : "",
      deep,
      `\n当前评测版本：${CFG.VERSION}`
    ].filter(Boolean).join("\n");
  }

  /* ---------- 调用课程代理（统一走 api.js，协议见该文件）---------- */
  async function callProxy(system, messages) {
    const r = await HW3API.chat(messages, {
      system: system,
      session: session,
      version: CFG.VERSION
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
      cites.forEach(x => { if (!uniq.some(u => u.source === x.source)) uniq.push(x); });
      c.innerHTML = "<b>参考出处（来自课程课件）</b><ul>" +
        uniq.slice(0, 4).map(x => `<li>${x.week}：${x.source}</li>`).join("") + "</ul>";
      bub.appendChild(c);
    }
    wrap.appendChild(av); wrap.appendChild(bub);
    chatEl.appendChild(wrap);
    chatEl.scrollTop = chatEl.scrollHeight;
    return bub;
  }

  /* ---------- 提交 ---------- */
  async function onSubmit(e) {
    e.preventDefault();
    const q = inputEl.value.trim();
    if (!q || sendBtn.disabled) return;
    inputEl.value = "";
    inputEl.style.height = "auto";
    addMsg("user", q);
    sendBtn.disabled = true;
    typingEl.hidden = false;

    const retrieved = retrieve(q);
    const system = buildSystemPrompt(retrieved);
    // system 作为独立字段发送；messages 只放对话轮次，最后一条是当前提问
    const messages = history.concat([{ role: "user", content: q }]);

    let answer = "";
    try {
      answer = await callProxy(system, messages);
    } catch (err) {
      answer = "抱歉，这次没能得到回复（" + err.message + "）。\n\n" +
        "请检查：① 是否联网；② config.js 里的 PROJECT 是否已填成你在 /hw3 创建的 6 位项目码；" +
        "③ 今天的调用额度是否用完。若本地双击打开（file://）失败，可改用本地服务器打开。";
      addMsg("bot", answer, null);
      typingEl.hidden = true; sendBtn.disabled = false;
      return;
    }

    addMsg("bot", answer, retrieved.cites);
    history.push({ role: "user", content: q }, { role: "assistant", content: answer });
    history = history.slice(-CFG.KEEP_TURNS * 2);
    sessionLog.push({ version: CFG.VERSION, q, answer, cites: retrieved.cites.length, ts: Date.now() });
    try { localStorage.setItem("hw3_session_log", JSON.stringify(sessionLog)); } catch (_) {}
    typingEl.hidden = true;
    sendBtn.disabled = false;
    inputEl.focus();
  }

  init();
})();
