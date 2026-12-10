/* 工程心理学 · 检索器（对话页与评测台共用）
 *
 * 解决的老问题：
 *   旧版按"整句包含 + 单字命中"打分，结果卡片越长越容易被检索到（W9 永远第一），
 *   且只有 FAQ 原句才能匹配 —— 表现为"预设问题答得好，其它问题答得空"。
 *
 * 现在的做法：
 *   1) 在「页」这一级检索。材料是 360 张课件页原文，一页讲清一个点，粒度足够细。
 *   2) 用字符 bigram 余弦相似度，再按文本长度归一化 —— 长页不会因为字多就占便宜。
 *   3) 标题命中加权 2.2 倍：课件页标题就是这一页的知识点，标题对上基本就对了。
 *   4) 人工整理的周术语表（WEEK_KEYWORDS）做精确加分，弥补中文没有分词的模糊性。
 *   5) 先聚合到「周」，取最相关的 1–2 周，再把这两周里分数最高的若干页原文取出来。
 *
 * 对外：
 *   Retrieval.search(query, {budget, maxPages}) -> {weeks, pages, cites, debug}
 *   Retrieval.context(hit)                      -> 拼成注入 system prompt 的文本
 *   Retrieval.citeLine(hit)                     -> "W9 p13–15" 这样的出处串
 */
(function () {
  "use strict";

  const PAGES = (window.LECTURE_PAGES || []).filter(p => p && p.x && p.t);
  const KW = window.WEEK_KEYWORDS || {};
  const WEEK_ORDER = ["W1", "W2", "W3", "W4", "W5", "W6", "W7", "W8", "W9", "W10"];

  // 停用词：只影响"用哪些字去匹配"，不改变展示给用户的文字
  const STOP = ["请问", "请帮我", "帮我", "详细介绍", "详细讲讲", "详细说明", "详细", "具体说明",
    "具体", "解释", "说明", "介绍", "讲解", "讲一下", "讲讲", "说说", "展开说", "展开", "分析一下",
    "分析", "一下", "什么是", "什么叫", "是什么", "怎么样", "为什么", "如何", "怎么", "能不能",
    "可不可以", "我想知道", "我想", "想知道", "告诉我", "谢谢", "你好", "区别", "不同",
    "的", "地", "得", "了", "吗", "呢", "吧", "啊", "呀", "是", "在", "和", "与", "及", "或",
    "对", "把", "被", "给", "让", "从", "到", "有", "没有", "都", "也", "就", "还", "很", "太",
    "更", "最", "这", "那", "些", "一个", "一些", "我们", "你们", "他们", "我", "你", "他", "她",
    "它", "能", "会", "可以", "应该", "需要", "要", "请", "个", "不"]
    .sort((a, b) => b.length - a.length);

  const PUNCT = /[\s，。？！、：；（）()「」『』“”‘’"'’\-—–·…\/\\|,.!?;:%\[\]{}<>《》〈〉=+*&^$#@~`]+/g;

  function norm(s) {
    let t = String(s == null ? "" : s).toLowerCase();
    if (t.normalize) { try { t = t.normalize("NFKC"); } catch (e) { /* 老浏览器忽略 */ } }
    return t.replace(PUNCT, "");
  }

  function stripStop(t) {
    for (let i = 0; i < STOP.length; i++) {
      const w = STOP[i];
      if (t.indexOf(w) >= 0) t = t.split(w).join("");
    }
    return t;
  }

  function bigrams(t) {
    const out = new Set();
    for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
    if (t.length === 1) out.add(t);
    return out;
  }

  function overlap(Q, P) {
    let hits = 0;
    Q.forEach(g => { if (P.has(g)) hits++; });
    return hits;
  }

  /** 查询与文本是否存在 ≥n 字的连续重合（中文 n=3 基本可视为真相关） */
  function hasRun(q, text, n) {
    if (!q || q.length < n) return false;
    for (let i = 0; i + n <= q.length; i++) {
      if (text.indexOf(q.slice(i, i + n)) >= 0) return true;
    }
    return false;
  }

  /* 页索引缓存：评测台要连跑 15 题，每题重建 360 页的 bigram 会很慢，这里只建一次 */
  const INDEX = [];
  function indexOf(idx) {
    if (INDEX[idx]) return INDEX[idx];
    const pg = PAGES[idx];
    const tN = norm(pg.t);
    const full = tN + norm(pg.x);
    INDEX[idx] = { t: tN, full: full, T: bigrams(tN), P: bigrams(full) };
    return INDEX[idx];
  }

  /** 周术语命中加分：查询里出现了某周的专有术语，该周的页整体加分 */
  function weekBonus(queryNorm) {
    const bonus = {};
    Object.keys(KW).forEach(w => {
      let hits = 0;
      for (const term of KW[w]) {
        const k = norm(term);
        if (k.length >= 2 && queryNorm.indexOf(k) >= 0) hits++;
      }
      if (hits > 0) bonus[w] = Math.min(hits, 3) * 0.45;
    });
    return bonus;
  }

  /**
   * @param {string} query 用户问题
   * @param {{budget?:number, maxPages?:number, threshold?:number}} opts
   */
  function search(query, opts) {
    opts = opts || {};
    const budget = opts.budget || 8000;      // 注入正文的字数上限
    const maxPages = opts.maxPages || 12;     // 最多取几页
    const threshold = opts.threshold == null ? 0.06 : opts.threshold;

    const queryNorm = norm(query);
    const clean = stripStop(queryNorm);
    const Q = bigrams(clean);
    const bonus = weekBonus(queryNorm);

    if (!Q.size || !PAGES.length) {
      return { weeks: [], pages: [], cites: [], debug: { clean: clean, qBigrams: 0, note: "查询为空或没有讲义库" } };
    }

    // 硬门槛：命中 ≥2 个 bigram，或与某页有 ≥3 字连续重合。
    // 前者挡掉「今天天气」碰上「今天分五段」这种巧合（只共 1 个 bigram），
    // 后者放过「共享心智模型」这类查询 —— 术语没分好词，但连续 3 字对上了就是真相关。
    const minHits = Q.size <= 1 ? 1 : 2;

    const scored = [];
    for (let idx = 0; idx < PAGES.length; idx++) {
      const pg = PAGES[idx];
      const ix = indexOf(idx);
      const hits = overlap(Q, ix.P);
      const run3 = hasRun(clean, ix.full, 3);
      if (hits < minHits && !run3) continue;
      const th = overlap(Q, ix.T);
      const cos = hits / Math.sqrt(Q.size * Math.max(ix.P.size, 1));
      const tcos = th / Math.sqrt(Q.size * Math.max(ix.T.size, 1));
      const score = cos + tcos * 2.2 + (run3 ? 0.08 : 0) + (bonus[pg.w] || 0);
      if (score < threshold) continue;
      // 该周没有任何术语支撑，且只是弱匹配 → 丢掉。
      // 例：问「共享心智模型」（课程未讲）时，靠"模型""协作"会凑到 W7/W2，
      // 这种材料给模型反而诱导它硬答。宁可返回空，让它老实说"课件没讲"。
      if (!(bonus[pg.w] > 0) && score < 0.9) continue;
      scored.push({ i: pg.i, w: pg.w, p: pg.p, t: pg.t, x: pg.x, score: score, hits: hits });
    }

    if (!scored.length) {
      return { weeks: [], pages: [], cites: [], debug: { clean: clean, qBigrams: Q.size, minHits: minHits, note: "没有页命中" } };
    }

    scored.sort((a, b) => b.score - a.score);

    // 聚合到周
    const acc = {};
    scored.forEach(o => {
      if (!acc[o.w]) acc[o.w] = { w: o.w, score: 0, n: 0, best: 0 };
      acc[o.w].score += o.score;
      acc[o.w].n++;
      if (o.score > acc[o.w].best) acc[o.w].best = o.score;
    });
    const ranked = Object.keys(acc).map(k => acc[k]).sort((a, b) => b.score - a.score);

    // 通常取 1–2 周；若第 3 周与第 2 周接近，也带上（跨周问题如"7 和 4"）
    const keep = [ranked[0].w];
    if (ranked[1] && ranked[1].score >= ranked[0].score * 0.25) keep.push(ranked[1].w);
    if (ranked[2] && ranked[2].score >= ranked[0].score * 0.6 && keep.length < 3) keep.push(ranked[2].w);

    // 在这几周里挑页，控制总字数
    const allowed = {};
    keep.forEach(w => { allowed[w] = true; });
    const picked = [];
    let used = 0;
    for (const o of scored) {
      if (!allowed[o.w]) continue;
      if (picked.length >= maxPages) break;
      if (used + o.x.length > budget && picked.length >= 3) break;
      picked.push(o);
      used += o.x.length;
    }
    if (picked.length < 3) {
      for (const o of scored) {
        if (picked.length >= 3) break;
        if (picked.indexOf(o) < 0) { picked.push(o); used += o.x.length; }
      }
    }

    // 按周次、页码排序，读起来像一份连贯的讲义
    picked.sort((a, b) => (WEEK_ORDER.indexOf(a.w) - WEEK_ORDER.indexOf(b.w)) || (parseInt(a.p, 10) - parseInt(b.p, 10)));

    const weeks = keep.map(w => ({ w: w, score: acc[w].score, pages: picked.filter(o => o.w === w).length }));
    const cites = weeks.map(x => {
      const ps = picked.filter(o => o.w === x.w).map(o => parseInt(o.p, 10)).sort((a, b) => a - b);
      const ranges = [];
      let start = ps[0], prev = ps[0];
      for (let k = 1; k < ps.length; k++) {
        if (ps[k] === prev + 1) { prev = ps[k]; continue; }
        ranges.push(start === prev ? String(start) : start + "–" + prev);
        start = prev = ps[k];
      }
      if (ps.length) ranges.push(start === prev ? String(start) : start + "–" + prev);
      return { week: x.w, pages: ranges.join("、") };
    });

    return {
      weeks: weeks,
      pages: picked,
      cites: cites,
      debug: {
        clean: clean,
        qBigrams: Q.size,
        bonus: bonus,
        scanned: scored.length,
        chars: used,
        top: scored.slice(0, 5).map(o => o.w + "p" + o.p + "(" + o.score.toFixed(2) + ")")
      }
    };
  }

  /** 拼成注入 system prompt 的讲义正文 */
  function context(hit, opts) {
    if (!hit || !hit.pages || !hit.pages.length) return "";
    const maxChars = (opts && opts.maxChars) || 9000;
    const out = [];
    let used = 0;
    for (const o of hit.pages) {
      const head = "【" + o.w + " · 第" + o.p + "页｜" + o.t + "】";
      const block = head + "\n" + o.x;
      if (used + block.length > maxChars && out.length >= 3) break;
      out.push(block);
      used += block.length;
    }
    return out.join("\n\n");
  }

  /** "W9 p13–15；W7 p162" 这样的出处串 */
  function citeLine(hit) {
    if (!hit || !hit.cites || !hit.cites.length) return "";
    return hit.cites.map(c => c.week + " p" + c.pages).join("；");
  }

  window.Retrieval = { search: search, context: context, citeLine: citeLine, _norm: norm, _bigrams: bigrams };
})();
