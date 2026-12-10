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

  /* 「轻归一化」：保留撇号，用来做术语/符号匹配。
   * 中文课件里 d′ 常写成 d'、β 是单个希腊字母——这些都没法进 bigram，
   * 只能靠术语表直接查。所以先统一撇号写法，再只去空白和标点（留着 ' ）。 */
  const LITE_PUNCT = /[\s，。？！、：；（）()「」『』“”‘’\-—–·…\/\\|,.!?;:%\[\]{}<>《》〈〉=+*&^$#@~`]+/g;
  function liteNorm(s) {
    let t = String(s == null ? "" : s).toLowerCase();
    if (t.normalize) { try { t = t.normalize("NFKC"); } catch (e) {} }
    return t.replace(/[′’‘´`]/g, "'").replace(LITE_PUNCT, "");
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
    INDEX[idx] = {
      t: tN, full: full, T: bigrams(tN), P: bigrams(full),
      liteT: liteNorm(pg.t), liteB: liteNorm(pg.x)
    };
    return INDEX[idx];
  }

  /* 同义组：同一个概念的几种叫法要能互相命中。
   * 课程讲义里「情境意识」几乎都写成「态势感知」，学生按教材写「情境意识」就查不到；
   * 「认知负荷 / 心理负荷 / 工作负荷」在教学里也是同一件事的三个口径。 */
  const SYN_GROUPS = [
    ["情境意识", "态势感知", "situation awareness", "sa"],
    ["认知负荷", "心理负荷", "工作负荷", "负荷"],
    ["d′", "d'", "d-prime", "d prime", "辨别力", "敏感性"],
    ["β", "贝塔", "判定标准", "决策标准"],
    ["组块", "chunk"],
    ["告警", "报警", "alert"],
    ["误报", "虚警", "false alarm"],
    ["颜色编码", "色彩编码"],
    ["工作记忆", "短时记忆"]
  ];

  /* 术语索引：术语 -> {weeks: 属于哪几周, aliases: 同义说法} */
  const TERMS = [];
  (function buildTerms() {
    const map = {};
    Object.keys(KW).forEach(w => {
      KW[w].forEach(term => {
        const k = liteNorm(term);
        if (!k) return;
        if (!map[k]) { map[k] = { key: k, weeks: {}, aliases: { k: true } }; TERMS.push(map[k]); }
        map[k].weeks[w] = true;
      });
    });
    SYN_GROUPS.forEach(group => {
      const ks = group.map(liteNorm).filter(Boolean);
      const weeksSet = {};
      const aliases = {};
      ks.forEach(k => {
        aliases[k] = true;
        if (map[k]) Object.keys(map[k].weeks).forEach(w => { weeksSet[w] = true; });
      });
      const merged = TERMS.find(t => ks.indexOf(t.key) >= 0);
      const target = merged || { key: ks[0], weeks: {}, aliases: {} };
      if (!merged) TERMS.push(target);
      Object.keys(weeksSet).forEach(w => { target.weeks[w] = true; });
      Object.keys(aliases).forEach(a => { target.aliases[a] = true; });
      // 同一组里的其它条目也指向同一份别名与周集合
      ks.forEach(k => {
        if (map[k] && map[k] !== target) {
          Object.keys(aliases).forEach(a => { map[k].aliases[a] = true; });
          Object.keys(weeksSet).forEach(w => { map[k].weeks[w] = true; });
        }
      });
    });
  })();

  /** 查询里出现了哪些术语（返回 {weeks:{}, aliases:[]} 列表） */
  function queryTerms(queryLite) {
    const out = [];
    TERMS.forEach(t => {
      if (queryLite.indexOf(t.key) >= 0) {
        out.push({ key: t.key, weeks: t.weeks, aliases: Object.keys(t.aliases) });
      }
    });
    return out;
  }

  /** 周术语命中加分：查询里出现了某周的专有术语，该周的页整体加分 */
  function weekBonus(queryTermsList) {
    const bonus = {};
    queryTermsList.forEach(x => {
      // 长术语更可信（4 字以上算满权重），单字符符号如 β、d' 只给一半
      const wgt = x.key.length >= 4 ? 0.45 : (x.key.length >= 2 ? 0.4 : 0.3);
      Object.keys(x.weeks).forEach(w => {
        bonus[w] = Math.min((bonus[w] || 0) + wgt, 1.35);
      });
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
    const termsInQuery = queryTerms(liteNorm(query));
    const bonus = weekBonus(termsInQuery);

    if ((!Q.size && !termsInQuery.length) || !PAGES.length) {
      return { weeks: [], pages: [], cites: [], debug: { clean: clean, qBigrams: 0, note: "查询为空或没有讲义库" } };
    }

    // 硬门槛：命中 ≥2 个 bigram，或与某页有 ≥3 字连续重合，或命中 ≥2 个周术语。
    // 前两条挡巧合（「今天天气」碰上「今天分五段」），第三条专门救符号型提问：
    // 「d′ 和 β 差在哪」拆不出有意义的 bigram，但术语表里 d' 和 β 都在。
    const minHits = Q.size <= 1 ? 1 : 2;

    const scored = [];
    for (let idx = 0; idx < PAGES.length; idx++) {
      const pg = PAGES[idx];
      const ix = indexOf(idx);
      const hits = overlap(Q, ix.P);
      const run3 = hasRun(clean, ix.full, 3);
      let termScore = 0, ownHits = 0;
      termsInQuery.forEach(x => {
        let best = 0, found = false;
        x.aliases.forEach(a => {
          if (!a) return;
          if (ix.liteT.indexOf(a) >= 0) { if (0.55 > best) best = 0.55; found = true; }
          else if (ix.liteB.indexOf(a) >= 0) { if (0.18 > best) best = 0.18; found = true; }
        });
        if (!found) return;
        const own = !!x.weeks[pg.w];   // 这一页所属的周，正好是术语归属的周
        if (own) ownHits++;
        // 外周的命中只算一半：W1 是全课总览，几乎每个词都提过一句，
        // 不折半的话任何问题都会被 W1 抢走。
        termScore += best * (own ? 1 : 0.5);
      });
      const strongTerm = termScore >= 0.5 || ownHits >= 1;
      if (hits < minHits && !run3 && !strongTerm) continue;
      const th = overlap(Q, ix.T);
      const cos = hits / Math.sqrt(Math.max(Q.size, 1) * Math.max(ix.P.size, 1));
      const tcos = th / Math.sqrt(Math.max(Q.size, 1) * Math.max(ix.T.size, 1));
      const score = cos + tcos * 2.2 + (run3 ? 0.08 : 0) + termScore + (bonus[pg.w] || 0);
      if (score < threshold) continue;
      // 该周没有任何术语支撑，且只是弱匹配 → 丢掉。
      // 例：问「共享心智模型」（课程未讲）时，靠"模型""协作"会凑到 W7/W2，
      // 这种材料给模型反而诱导它硬答。宁可返回空，让它老实说"课件没讲"。
      if (!(bonus[pg.w] > 0) && termScore < 0.5 && score < 0.9) continue;
      scored.push({ i: pg.i, w: pg.w, p: pg.p, t: pg.t, x: pg.x, score: score, hits: hits + ownHits });
    }

    if (!scored.length) {
      return { weeks: [], pages: [], cites: [], debug: { clean: clean, qBigrams: Q.size, minHits: minHits, note: "没有页命中" } };
    }

    scored.sort((a, b) => b.score - a.score);

    // 聚合到周：用「最好的几页」而不是「所有页求和」。
    // 求和会让页多的周赢——问 NASA-TLX 时 W8 有十来页都提过一句"负荷"，
    // 加起来比 W10 那张真正讲 NASA-TLX 的页还高，答出来就跑到态势感知去了。
    const acc = {};
    scored.forEach(o => {
      if (!acc[o.w]) acc[o.w] = { w: o.w, scores: [], n: 0 };
      acc[o.w].scores.push(o.score);
      acc[o.w].n++;
    });
    const ranked = Object.keys(acc).map(k => {
      const arr = acc[k].scores.slice().sort((a, b) => b - a);
      const top = arr.slice(0, 4);
      const s = top[0] + 0.3 * top.slice(1).reduce((a, b) => a + b, 0);
      return { w: k, score: s, n: arr.length, best: top[0] };
    }).sort((a, b) => b.score - a.score);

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

    const scoreOf = {};
    ranked.forEach(r => { scoreOf[r.w] = r.score; });
    const weeks = keep.map(w => ({ w: w, score: scoreOf[w] || 0, pages: picked.filter(o => o.w === w).length }));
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
        terms: termsInQuery.map(x => x.w + ":" + x.t).slice(0, 12),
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
