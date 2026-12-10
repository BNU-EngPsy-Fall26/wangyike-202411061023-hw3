/* 工程心理学 · system prompt 构造（对话页与评测台共用）
 *
 * 为什么要共用：如果对话页注入讲义、评测台不注入，两边的回答质量就不是一回事，
 * 评出来的分数也代表不了学生实际用的那个智能体。这里统一一处，谁调用都一样。
 *
 * 对外：Prompt.build(persona, hit, query, {version, deep, scene}) -> string
 */
(function () {
  "use strict";

  // "要细节"的信号词：决定是否要求展开机制，而不是一律给三段短句
  const DETAIL_RE = /详细|展开|讲讲|讲一下|具体|为什么|机制|原理|举例|例子|介绍|说明|分析|比较|区别|怎么|如何|有哪些|是怎么回事/;

  function build(persona, hit, query, opts) {
    opts = opts || {};
    const R = window.Retrieval;
    const P = persona || {};
    hit = hit || { weeks: [], pages: [], cites: [] };

    const lectures = R ? R.context(hit, { maxChars: opts.maxChars || 9000 }) : "";
    const citeStr = R ? R.citeLine(hit) : "";
    const weeks = (hit.weeks || []).map(w => w.w).join("、");

    const wantsDetail = DETAIL_RE.test(String(query || ""));
    const answerRule = wantsDetail
      ? "这题要讲透。按层次展开：① 一句话结论；② 机制与因果链，说清\"为什么是这样\"；" +
        "③ 关键条件与边界（什么时候成立、什么时候不成立）；④ 课件里的具体例子或数字；⑤ 对设计/工作的含义。" +
        "300–700 字，宁可写长也要把机制讲清，不要压成几个空泛短句。"
      : "150–300 字：先结论，再要点，末行给出处。";

    const deep = (opts.deep && (hit.weeks || []).some(w => w.w === "W9"))
      ? "\n\n【W9 深挖技能（工作记忆类追问时用）】\n" +
        "高频误读：" + (opts.deep.misreadTable || []).map(m => m.misread + "→" + m.correct).join("；") + "\n" +
        "三步流程：" + (opts.deep.threeStepFlow || []).join(" ") + "\n" +
        (opts.deep.skills || []).map(s => s.name + ": " + s.steps.join(" / ")).join("\n")
      : "";

    const scope = P.scopeTable
      ? "\n范围处理：" + P.scopeTable.map(s => s.type + "=" + s.handle).join("；")
      : "";

    return [
      P.identity,
      P.identityDrift || "",
      P.tone,
      (P.toneRules || []).join(" "),
      P.boundary,
      "红线：" + (P.redlines || []).join("；"),
      "",
      "【本次知识依据】下面是从课程课件里检索到的原文（" + (weeks || "无命中") + "）。" +
      "这是你回答的主要材料，不是\"仅供参考\"：能讲多细就讲多细，" +
      "优先使用这里的术语、数字、例子和论证顺序，不要用你自己的泛泛常识替代课件内容。",
      lectures || "（这一次没有检索到相关课件页。如果问题属于 W1–W10，就直接说\"课件这部分我没检索到，不敢替你编\"；" +
        "若明显超出课程范围，按范围表处理。）",
      citeStr
        ? "\n【出处格式】回答最后固定一行：出处：" + citeStr + "（可再补文献名，如 Miller (1956)）。只能引用上面这些页的页码，不得编造页码。"
        : "",
      "\n【作答要求】" + answerRule,
      "材料不足以支撑用户要的细节时，明确说\"课件这一页没展开这部分\"，并说明你确切知道到哪一步；不得编造研究、数字或页码。",
      scope,
      deep,
      "\n当前版本：" + (opts.version || "v1")
    ].filter(Boolean).join("\n");
  }

  window.Prompt = { build: build };
})();
