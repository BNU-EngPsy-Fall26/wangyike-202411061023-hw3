# -*- coding: utf-8 -*-
"""生成 knowledge/lectures.js（页级讲义库）——可复现脚本

用途：把《工程心理学_课程知识全览_上/下.docx》按「编 → 页」切成机器可读的页块，
      供 retrieval.js 检索、注入 system prompt。只做格式转换，不改写课件内容。

用法：
    python tools/build_lectures.py

默认到上一级目录找这两个 docx；路径不对就改 SRC_DIR / FILES。
输出：knowledge/lectures.js（覆盖写入）
"""
import zipfile
import os
import re
import json
from collections import Counter
from xml.etree import ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                 # hw3_learning_agent/
SRC_DIR = os.path.dirname(ROOT)              # 项目上级目录（放 docx 的地方）
OUT = os.path.join(ROOT, 'knowledge', 'lectures.js')

FILES = ['工程心理学_课程知识全览_上.docx', '工程心理学_课程知识全览_下.docx']
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
BOOK_NUM = {'一': 1, '二': 2, '三': 3, '四': 4}
BOOK_RE = re.compile(r'^第([一二三四])编\s*·')
PAGE_RE = re.compile(r'^第(\d+)页\s*·\s*(.*)$')
MAX_PAGE_CHARS = 1200


def txt_of(el):
    return ''.join(t.text or '' for t in el.iter(W + 't'))


def extract(path):
    """按文档顺序抽出段落与表格行（表格行用 | 连接单元格）"""
    with zipfile.ZipFile(path) as z:
        root = ET.fromstring(z.read('word/document.xml'))
    body = root.find(W + 'body')
    out = []
    for child in body:
        if child.tag == W + 'p':
            s = txt_of(child).strip()
            if s:
                out.append(s)
        elif child.tag == W + 'tbl':
            for tr in child.findall(W + 'tr'):
                cells = [txt_of(tc).strip().replace('\n', ' ') for tc in tr.findall(W + 'tc')]
                row = ' | '.join(cells).strip(' |')
                if row:
                    out.append(row)
    return out


def week_of(book, page):
    """编 + 页范围 → 周次。范围依据课件里的 PART/WEEK 分隔页与页标题序列核对得出。"""
    if book == 1:                                   # W1–W4
        if 2 <= page <= 47 or 56 <= page <= 60:
            return 'W1'
        if 48 <= page <= 55 or 61 <= page <= 101:
            return 'W2'
        if 102 <= page <= 142:
            return 'W3'
        if 143 <= page <= 179:
            return 'W4'
    elif book == 2:                                 # W5–W8
        if 2 <= page <= 80:
            return 'W5'
        if 81 <= page <= 132:
            return 'W6'
        if 133 <= page <= 174:
            return 'W7'
        if 175 <= page <= 222:
            return 'W8'
    elif book == 3:
        return 'W9'
    elif book == 4:
        return 'W10'
    return None


def main():
    lines = []
    for f in FILES:
        p = os.path.join(SRC_DIR, f)
        if not os.path.exists(p):
            raise SystemExit('找不到源文件：%s（请修改 SRC_DIR / FILES）' % p)
        lines.extend(extract(p))

    # 切页块
    pages, book, cur = [], 0, None
    for l in lines:
        m = BOOK_RE.match(l)
        if m:
            book = BOOK_NUM[m.group(1)]
            cur = None
            continue
        m = PAGE_RE.match(l)
        if m:
            cur = {'book': book, 'page': int(m.group(1)), 'title': m.group(2), 'body': []}
            pages.append(cur)
            continue
        if cur is not None:
            cur['body'].append(l)

    for p in pages:
        p['title'] = re.sub(r'（本页含.*?）', '', p['title']).strip()
        body = []
        for b in p['body']:
            b = re.sub(r'（本页含.*?）', '', b).strip()
            b = re.sub(r'^第\d+页$', '', b).strip()
            if not b or b == p['title']:
                continue
            body.append(b)
        p['text'] = ' '.join(body).strip()

    # 同编同页若重复出现，保留正文最完整的一份
    best = {}
    for p in pages:
        key = (p['book'], p['page'])
        if key not in best or len(p['text']) > len(best[key]['text']):
            best[key] = p

    seen, items = set(), []
    for key, p in best.items():
        w = week_of(p['book'], p['page'])
        if not w or not p['title'] or len(p['text']) < 15:
            continue
        i = '%d-%d' % (p['book'], p['page'])
        if i in seen:
            continue
        seen.add(i)
        x = p['text']
        if len(x) > MAX_PAGE_CHARS:
            x = x[:MAX_PAGE_CHARS] + '…'
        items.append({'i': i, 'w': w, 'p': str(p['page']), 't': p['title'][:80], 'x': x})

    items.sort(key=lambda o: (o['w'], int(o['p'])))
    cnt, chars = Counter(), Counter()
    for it in items:
        cnt[it['w']] += 1
        chars[it['w']] += len(it['x'])

    head = (
        '/* 工程心理学 · 页级讲义库（由 tools/build_lectures.py 自动生成，勿手改）\n'
        ' * 每条 = 课件一页：i=编-页, w=周, p=页码, t=页标题, x=正文原文。\n'
        ' * 用途：检索命中哪些页，就把这些页原文注入 system prompt。\n'
        ' * 源：工程心理学_课程知识全览_上/下.docx，共 %d 条 %d 字。\n */\n'
        % (len(items), sum(chars.values()))
    )
    js = head + 'window.LECTURE_PAGES = ' + json.dumps(items, ensure_ascii=False, separators=(',', ':')) + ';\n'
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write(js)

    print('写入 %s' % OUT)
    print('条数 %d，字数 %d，文件 %.1f KB' % (len(items), sum(chars.values()), os.path.getsize(OUT) / 1024))
    for w in ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9', 'W10']:
        print('  %-4s %3d 条 %6d 字' % (w, cnt.get(w, 0), chars.get(w, 0)))


if __name__ == '__main__':
    main()
