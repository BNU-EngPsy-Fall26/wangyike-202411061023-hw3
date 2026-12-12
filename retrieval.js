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
  /* 课件是四个 PDF：W1-04 / W05-08 / W09 / W10。出处行按册写（学生出处地图就这么写），
   * 页码才是同一套——按周写会变成「W3 p118」「W7 p144」，跟学生对不上。 */
  const DECK = {
    W1: "W1–04", W2: "W1–04", W3: "W1–04", W4: "W1–04",
    W5: "W05–08", W6: "W05–08", W7: "W05–08", W8: "W05–08",
    W9: "W9", W10: "W10"
  };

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

  /* 事务 / 行政页：作业要求、提交方式、评分标准、实验操作说明。
   * 这类页常把本周所有术语列一遍，检索分数虚高，但真正讲知识的是别的页 */
  const ADMIN_PAGE = /作业|提交|评分|操作说明|学习目标/;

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

  /* IDF：让「条形」「饼图」这种只在少数页出现的字组有分量，
   * 「数据」「同一」「好读」这种满课都是的字组几乎不算分。
   * 没有这一层时，问「条形图为什么比饼图好读」，靠"数据""一图"凑分的短页
   * 会把真正讲 Cleveland–McGill 的那页挤下去（v2.1 之前实测：p146 排在第 6 位）。
   * 全库统计一次、按页缓存范数，评测台连跑 15 题也不会重复算。 */
  let DF = null, DOCN = 0;
  const PNORM = [], TNORM = [];
  function buildDF() {
    if (DF) return;
    DF = Object.create(null);
    for (let i = 0; i < PAGES.length; i++) {
      const ix = indexOf(i);
      DOCN++;
      ix.P.forEach(g => { DF[g] = (DF[g] || 0) + 1; });
    }
  }
  function idf(g) {
    return Math.log((DOCN + 1) / ((DF[g] || 0) + 1)) + 1;
  }
  function setNorm(set, store, idx) {
    if (store[idx] != null) return store[idx];
    let s = 0;
    set.forEach(g => { const w = idf(g); s += w * w; });
    return (store[idx] = Math.sqrt(s) || 1);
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
    ["工作记忆", "短时记忆"],
    /* 图表/图示类：学生按教材写「条形图、饼图」，课件里也写「柱形图、饼状图」，
     * 中间还会夹一句「折线图」。不归一化的话，问「条形图为什么比饼图好读」
     * 会被判成"课件没讲过"——这正是 v2.1 修的那个 bug。 */
    ["条形图", "柱形图", "柱状图", "条图", "bar chart"],
    ["饼图", "饼形图", "饼状图", "扇形图", "pie chart"],
    ["折线图", "曲线图", "line chart", "line graph"],
    ["图表知觉", "图形知觉", "数据可视化", "可视化", "读图"],
    ["突现特征", "涌现特征", "emergent feature"],
    ["共同基线", "同一基线", "对齐基线", "共基线"]
  ];

  /* 术语索引：术语 -> {weeks: 属于哪几周, aliases: 同义说法} */
  const TERMS = [];
  (function buildTerms() {
    const map = {};
    Object.keys(KW).forEach(w => {
      KW[w].forEach(term => {
        const k = liteNorm(term);
        if (!k) return;
        // 注意这里是计算属性：写成 { k: true } 的话每个术语的别名都会变成字符串 "k"，
        // 于是任何标题里带字母 k 的页（Kim、Kraft…）都能白拿 0.55 分。v2.1 之前就是这个 bug。
        if (!map[k]) {
          const aliases = {};
          aliases[k] = true;
          map[k] = { key: k, weeks: {}, aliases: aliases };
          TERMS.push(map[k]);
        }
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

  /* 别名长度下限：中文两字（注意、刻度）够用，但拉丁短串会误命中——
   * 「sa」在「SAGAT」里、「fit」在「fitness」里都能匹配上。所以纯字母数字别名要求 ≥3 字符；
   * 但「d'」「β」这类带符号的真术语要放过，否则问 d′ 和 β 差在哪会一句都检索不到。 */
  const CJK = /[\u4e00-\u9fa5]/;
  const PURE_ALNUM = /^[a-z0-9]+$/;
  function usableAlias(a) {
    if (!a) return false;
    if (CJK.test(a)) return a.length >= 2;
    if (a.length >= 3) return true;
    return !PURE_ALNUM.test(a);
  }

  /** 查询里出现了哪些术语（返回 {weeks:{}, aliases:[]} 列表） */
  function queryTerms(queryLite) {
    const out = [];
    TERMS.forEach(t => {
      if (!usableAlias(t.key)) return;
      if (queryLite.indexOf(t.key) >= 0) {
        out.push({ key: t.key, t: t.key, weeks: t.weeks, aliases: Object.keys(t.aliases) });
      }
    });
    return out;
  }

  /* 【口语 → 课件术语】的机制映射（v2 新增）
   *
   * v1 的 K05 问「为什么记电话号码要分组念，看导航却要靠图」，答成了
   * 「组块化 + 北向上平面图」，还引了 W05–08 的页码——因为句子里的实词只有
   * 「号码」「念」「导航」「图」，W8 的显示/导航页反而先命中，W9 讲语音回路与
   * 视空间画板的那几页没进来。这不是知识库缺内容，是问法里没有术语。
   *
   * 所以按「这句话在问哪个机制」补一层检索词：**只影响打分文本，不改发给模型的问题**，
   * 扩展内容写进 debug 便于复核。术语本身仍由 keywords.js 的周表决定归属。
   */
  const CHART_RE = /(条形图|柱形图|柱状图|饼图|饼状图|折线图|扇形图|图例|刻度|基线|图表|可视化|数据墨水)/;

  const MECH_RULES = [
    { re: /(电话号码|号码|数字串|背数字|复述|念)/, add: "语音回路 复述 发音抑制 组块" },
    /* 「看图」这条要排除图表类提问：问条形图/饼图时补「视空间画板」只会把 W9 的成分页
     * 捎进来，反而稀释 W7 的图表页。只有问导航、地图这类空间任务时才补。 */
    { re: /(导航|地图|看图|图)/, not: CHART_RE, add: "视空间画板 心理地图" },
    { re: /(进化|扩容|更大|耗能|能量)/, add: "扩容 硬约束 体外记忆 外部化 静息能量" },
    { re: /(成分|分工|几部分|几个子系统)/, add: "语音回路 视空间画板 中央执行 情景缓冲器" }
  ];

  function mechExpand(text) {
    const t = String(text || "");
    const words = [];
    MECH_RULES.forEach(r => {
      if (r.not && r.not.test(t)) return;
      if (r.re.test(t)) words.push(r.add);
    });
    return words.join(" ");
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
    /* v2：8000 会在长周（W9 有 24 页）里把最贴题的页挤掉——K09 问「为什么不扩容」，
     * 标题就叫「人类为什么不继续扩容?」的第 21 页排第 11，正好被 budget 截在门外。
     * 提到 9000 后它进得来；system 总长仍远低于 40000 上限。 */
    const budget = opts.budget || 9000;      // 注入正文的字数上限
    const maxPages = opts.maxPages || 12;     // 最多取几页
    const threshold = opts.threshold == null ? 0.06 : opts.threshold;

    const queryNorm = norm(query);
    let clean = stripStop(queryNorm);

    /* 设计评估类提问（"评一评我们组项目的风险"）本身不带课程术语：
     * 只靠"车载""语音助手"这类词，只能命中一两页总览，凑不出 SEEV / 多资源 /
     * 工作记忆三条框架，答出来就是一张通用清单——正是 T3 判不合格的写法。
     * 这里做一次显式查询扩展：**发给模型的问题不变**，只是检索时多带几个框架词，
     * 让该进来的那几周进来。扩展内容写进 debug，方便复核为什么多给了这些页。 */
    const DESIGN_RE = /(风险|评估|评一评|点评|改法|怎么改|如何改|设计方案|方案|项目|人因)/;
    const FRAME_WORDS = "多资源 SEEV 工作记忆 负荷 危险区 设计";
    const expandDesign = !opts.noExpand && clean.length >= 6 && DESIGN_RE.test(clean);
    const mechWords = opts.noExpand ? "" : mechExpand(clean);
    const extra = [expandDesign ? FRAME_WORDS : "", mechWords].filter(Boolean).join(" ");
    const scoreClean = extra ? clean + norm(extra) : clean;

    const Q = bigrams(scoreClean);
    const termsInQuery = queryTerms(liteNorm(extra ? query + " " + extra : query));
    const bonus = weekBonus(termsInQuery);

    if ((!Q.size && !termsInQuery.length) || !PAGES.length) {
      return { weeks: [], pages: [], cites: [], debug: { clean: clean, qBigrams: 0, note: "查询为空或没有讲义库" } };
    }

    // 硬门槛：命中 ≥2 个 bigram，或与某页有 ≥3 字连续重合，或命中 ≥2 个周术语。
    // 前两条挡巧合（「今天天气」碰上「今天分五段」），第三条专门救符号型提问：
    // 「d′ 和 β 差在哪」拆不出有意义的 bigram，但术语表里 d' 和 β 都在。
    const minHits = Q.size <= 1 ? 1 : 2;

    buildDF();
    // 查询向量的加权长度：稀有字组占大头
    let qw = 0;
    Q.forEach(g => { const w = idf(g); qw += w * w; });
    qw = Math.sqrt(qw) || 1;

    /* 一次打分遍历。relaxed = 兜底模式：
     * 只在严格模式下"零命中"时才跑，专救那些术语表没收录、但课件里确实讲过的说法
     * （典型：「同样一组数据为什么条形图比饼图好读」——课件 W7 p143/144/146 现成就有，
     * 但旧规则要求本页术语命中，术语表里没有"条形图"，于是整页被丢掉，答成"课件没讲"）。
     * 兜底只认字面证据，且最多取 3 页，避免把不相干的页塞给模型。 */
    function runPass(relaxed) {
      const out = [];
      const thr = relaxed ? 0.03 : threshold;
      const collect = !!opts.explain;
      for (let idx = 0; idx < PAGES.length; idx++) {
        const pg = PAGES[idx];
        const ix = indexOf(idx);
        const hits = overlap(Q, ix.P);
        const run3 = hasRun(scoreClean, ix.full, 3);
        let termScore = 0, ownHits = 0;
        const hitAlias = collect ? [] : null;
        termsInQuery.forEach(x => {
          let best = 0, found = false;
          x.aliases.forEach(a => {
            if (!usableAlias(a)) return;
            if (ix.liteT.indexOf(a) >= 0) {
              if (0.55 > best) best = 0.55; found = true;
              if (collect) hitAlias.push(a + "@T");
            } else if (ix.liteB.indexOf(a) >= 0) {
              if (0.18 > best) best = 0.18; found = true;
              if (collect) hitAlias.push(a + "@B");
            }
          });
          if (!found) return;
          const own = !!x.weeks[pg.w];   // 这一页所属的周，正好是术语归属的周
          if (own) ownHits++;
          // 外周的命中只算一半：W1 是全课总览，几乎每个词都提过一句，
          // 不折半的话任何问题都会被 W1 抢走。
          termScore += best * (own ? 1 : 0.5);
        });
        const strongTerm = termScore >= 0.5 || ownHits >= 1;
        if (relaxed) {
          if (!(run3 || hits >= 3)) continue;   // 兜底只认"有字的证据"
        } else if (hits < minHits && !run3 && !strongTerm) {
          continue;
        }
        // 加权余弦：分子只累加两边都有的字组的 idf²，分母是各自加权范数
        let dot = 0, tdot = 0;
        Q.forEach(g => {
          if (ix.P.has(g)) { const w = idf(g); dot += w * w; }
          if (ix.T.has(g)) { const w = idf(g); tdot += w * w; }
        });
        const cos = dot / (qw * setNorm(ix.P, PNORM, idx));
        const tcos = tdot / (qw * setNorm(ix.T, TNORM, idx));
        let score = cos + tcos * 2.2 + (run3 ? 0.08 : 0) + termScore + (bonus[pg.w] || 0);
        // 作业/提交/评分这类页常常把本周术语全列一遍，命中率虚高但不是答案所在，压一档
        if (ADMIN_PAGE.test(pg.t)) score *= 0.82;
        if (score < thr) continue;
        if (!relaxed) {
          // 该周没有任何术语支撑，且只是弱匹配 → 丢掉。
          // 例：问「共享心智模型」（课程未讲）时，靠"模型""协作"会凑到 W7/W2，
          // 这种材料给模型反而诱导它硬答。宁可返回空，让它老实说"课件没讲"。
          // 但"≥3 字连续重合"或"≥3 个 bigram 同时命中"是字面上的硬证据（多半是术语本身
          // 就在这一页），不能再按弱匹配丢掉。
          const strongSurface = run3 || hits >= 3;
          if (!(bonus[pg.w] > 0) && termScore < 0.5 && !strongSurface && score < 0.9) continue;
        }
        out.push({ i: pg.i, w: pg.w, p: pg.p, t: pg.t, x: pg.x, score: score, hits: hits + ownHits,
          parts: { cos: cos, tcos: tcos, run3: run3 ? 0.08 : 0, term: termScore, wk: bonus[pg.w] || 0,
            alias: opts.explain ? hitAlias : undefined } });
      }
      return out;
    }

    let scored = runPass(false);
    let loose = false;
    if (!scored.length) {
      scored = runPass(true);
      loose = scored.length > 0;
    }

    if (!scored.length) {
      return { weeks: [], pages: [], cites: [], loose: false, debug: { clean: clean, qBigrams: Q.size, minHits: minHits, note: "没有页命中" } };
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

    // 在这几周里挑页，控制总字数。兜底模式下只取 3 页：宁可少给，
    // 也别把只是"字面像"的页当成依据堆给模型。
    const pageCap = loose ? 3 : maxPages;
    const allowed = {};
    keep.forEach(w => { allowed[w] = true; });
    const picked = [];
    let used = 0;
    for (const o of scored) {
      if (!allowed[o.w]) continue;
      if (picked.length >= pageCap) break;
      if (used + o.x.length > budget && picked.length >= 3) break;
      picked.push(o);
      used += o.x.length;
    }
    /* 页数不够时**只在本周里补**，不跨周凑数。
     * 早先这里会从全局补到 3 页，结果「菜单不超过 7 项」除了 W9 p23 还会捎上
     * W7 的颜色编码页和 W4 的告警页——那些页只是字面像（都提到「不超过 7」），
     * 一带进来模型就可能引错页码。宁可只给一页，也不给看着像的页。 */
    if (!picked.length) {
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
    // 出处按「册」分组，不按周：学生出处地图写的是「W1–04 p103」「W05–08 p146」，
    // 不是「W7 p144」。同一册里 W3 与 W4 的页码本来就连续，按册合并才不会出现
    // 「W3 p118、W4 p118」这种看着像两个页码的写法，也不会跟学生的表对不上。
    const cites = deckGroups(picked).map(g => ({ week: g.deck, pages: g.pages }));

    return {
      weeks: weeks,
      pages: picked,
      cites: cites,
      loose: loose,     // true = 这批页只是字面相近，须在回答里声明"不确定是不是这一页"
      debug: {
        clean: clean,
        expanded: extra,
        qBigrams: Q.size,
        loose: loose,
        terms: termsInQuery.map(x => Object.keys(x.weeks).join("/") + ":" + x.t).slice(0, 12),
        bonus: bonus,
        scanned: scored.length,
        chars: used,
        top: scored.slice(0, 5).map(o => o.w + "p" + o.p + "(" + o.score.toFixed(2) + ")"),
        explain: opts.explain ? scored.slice(0, 8).map(o => o.w + "p" + o.p + " " + JSON.stringify(o.parts)) : undefined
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
  /* 页码区间压缩：[118,119,121] -> "118–119、121" */
  function compressPages(nums) {
    const ps = nums.filter(n => !isNaN(n)).sort((a, b) => a - b);
    const out = [];
    let start = ps[0], prev = ps[0];
    for (let k = 1; k < ps.length; k++) {
      if (ps[k] === prev + 1) { prev = ps[k]; continue; }
      out.push(start === prev ? String(start) : start + "–" + prev);
      start = prev = ps[k];
    }
    if (ps.length) out.push(start === prev ? String(start) : start + "–" + prev);
    return out.join("、");
  }

  /* 把命中的页按册分组：W1–W4 归 "W1–04"，W5–W8 归 "W05–08"，W9/W10 各自成册 */
  function deckGroups(pages) {
    const byDeck = {};
    (pages || []).forEach(p => {
      const deck = DECK[p.w] || p.w;
      (byDeck[deck] = byDeck[deck] || []).push(parseInt(p.p, 10));
    });
    return Object.keys(byDeck).map(deck => ({ deck: deck, pages: compressPages(byDeck[deck]) }));
  }

  function citeLine(hit) {
    if (!hit || !hit.pages || !hit.pages.length) return "";
    return deckGroups(hit.pages).map(g => g.deck + " p" + g.pages).join("；");
  }

  window.Retrieval = {
    search: search, context: context, citeLine: citeLine,
    _norm: norm, _bigrams: bigrams, _terms: TERMS, _syn: SYN_GROUPS, _liteNorm: liteNorm
  };
})();
