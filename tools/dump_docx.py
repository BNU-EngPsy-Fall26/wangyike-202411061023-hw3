# -*- coding: utf-8 -*-
"""把 docx 无损抽取成纯文本（段落 + 表格），供人工/模型核对。
用法: python dump_docx.py <docx> <out.txt>
"""
import sys, zipfile, re
from xml.etree import ElementTree as ET

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


def para_text(p):
    out = []
    for node in p.iter():
        tag = node.tag
        if tag == W + 't':
            out.append(node.text or '')
        elif tag == W + 'tab':
            out.append('\t')
        elif tag == W + 'br':
            out.append('\n')
    return ''.join(out)


def para_style(p):
    pPr = p.find(W + 'pPr')
    if pPr is None:
        return ''
    ps = pPr.find(W + 'pStyle')
    if ps is None:
        return ''
    return ps.get(W + 'val') or ''


def table_text(tbl):
    rows = []
    for tr in tbl.findall(W + 'tr'):
        cells = []
        for tc in tr.findall(W + 'tc'):
            texts = [para_text(p) for p in tc.findall(W + 'p')]
            cells.append(' / '.join(x.strip() for x in texts if x.strip()))
        rows.append(' ｜ '.join(cells))
    return '\n'.join(rows)


def main():
    src, dst = sys.argv[1], sys.argv[2]
    with zipfile.ZipFile(src) as z:
        xml = z.read('word/document.xml')
    root = ET.fromstring(xml)
    body = root.find(W + 'body')
    lines = []
    n = 0
    for child in body:
        if child.tag == W + 'p':
            txt = para_text(child).strip()
            if not txt:
                continue
            n += 1
            st = para_style(child)
            head = ''
            if st:
                m = re.search(r'(\d)', st)
                if st.lower().startswith('heading') and m:
                    head = '#' * int(m.group(1)) + ' '
                elif st.lower() in ('title',):
                    head = '# '
            lines.append('[%04d]%s%s' % (n, head, txt))
        elif child.tag == W + 'tbl':
            n += 1
            lines.append('[%04d] <TABLE>' % n)
            lines.append(table_text(child))
            lines.append('</TABLE>')
    with open(dst, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    print('paragraph/table blocks:', n)


if __name__ == '__main__':
    main()
