#!/usr/bin/env python3
"""翻译批次的编号录入与自检工具。

    python3 batch-tool.py show <批次名>     生成带编号的英文清单 results/<批次名>.src.txt
    python3 batch-tool.py apply <批次名>    读 results/<批次名>.tsv（每行「编号<TAB>译文」），写出 results/<批次名>.out.json 并校验
    python3 batch-tool.py review <批次名>   生成「编号<TAB>英文<TAB>译文<TAB>参考」对照表 results/<批次名>.review.txt
    python3 batch-tool.py fix <批次名>      读 results/<批次名>.fix.tsv（每行「编号<TAB>新译文」），改 out.json 并校验
    python3 batch-tool.py check <批次名>    只校验已有的 out.json
    python3 batch-tool.py all               校验全部已有 out.json 的批次

清单与对照表都带最后一列「参考」：用词最相近的现有译文（term-lookup.py 的索引），供对齐译法。
批次名是 batches/ 下的文件名去掉 .json，例如 batch-fe-03；层名取 fe（前端）、shell（桌面壳）、fs（frame-shell）、dyn（动态文案）、at（Artifact 编辑器）。清单和对照表写在文件里，用编辑器或 Read 工具查看。
清单、对照表和 tsv 里，换行、制表符、反斜杠分别写成 \\n、\\t、\\\\；以 # 开头的行是注释。

校验内容：编号齐全（同一编号出现多次时以最后一行为准）；ICU MessageFormat 结构；错别字；术语规范（与 audit-glossary.py 共用
common5x.string_issues）。译文与英文相同、含「你」、首尾空白与英文不一致时只提示，不算失败。
编号有误时不写出文件。最后一行是 RESULT: PASS … 或 RESULT: FAIL (n)，退出码随之。
"""
import importlib.util, json, os, re, sys
from common5x import WORK, struct_ok, string_issues

BATCHES = os.path.join(WORK, 'batches')
RESULTS = os.path.join(WORK, 'results')
# 批次名 -> 词典层（术语规则里按层区分的只有 CODE_KIND_KEYS）
LAYERS = 'fe|shell|fs|dyn|at'
def layer_of(name):
    return {'batch-fe': 'fe', 'batch-shell': 'sh', 'batch-fs': 'fs', 'batch-dyn': 'dyn', 'batch-at': 'at'}[re.match(r'batch-(fe|shell|fs|dyn|at)', name).group(0)]

def precedents():
    spec = importlib.util.spec_from_file_location('term_lookup', os.path.join(WORK, 'term-lookup.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.Precedents()

def cut(text, n):
    return text if len(text) <= n else text[:n - 1] + '…'

def reference(index, en):
    return ' ‖ '.join('%s → %s' % (cut(e, 90), cut(z, 60)) for e, z in index.similar(en, 2))

def esc(text):
    return text.replace('\\', '\\\\').replace('\n', '\\n').replace('\t', '\\t')

def unesc(text):
    out, i = [], 0
    while i < len(text):
        if text[i] == '\\' and i + 1 < len(text) and text[i + 1] in 'nt\\':
            out.append({'n': '\n', 't': '\t', '\\': '\\'}[text[i + 1]])
            i += 2
        else:
            out.append(text[i])
            i += 1
    return ''.join(out)

def load_batch(name):
    path = os.path.join(BATCHES, name + '.json')
    if not os.path.isfile(path):
        sys.exit('没有这个批次: %s' % path)
    src = json.load(open(path, encoding='utf-8'))
    width = max(3, len(str(len(src))))
    return [(i + 1, k, str(src[k])) for i, k in enumerate(sorted(src))], width

def read_tsv(path, items):
    """-> (编号 -> 译文, 错误列表)"""
    if not os.path.isfile(path):
        return {}, ['找不到 %s' % path]
    known = {n for n, _k, _en in items}
    got, errs = {}, []
    for ln, raw in enumerate(open(path, encoding='utf-8'), 1):
        line = raw.rstrip('\r\n')
        if not line.strip() or line.startswith('#'):
            continue
        if '\t' not in line:
            errs.append('第 %d 行没有制表符: %s' % (ln, line[:60]))
            continue
        num, _, text = line.partition('\t')
        num = num.strip()
        if not num.isdigit() or int(num) not in known:
            errs.append('第 %d 行的编号不存在: %s' % (ln, num))
            continue
        if not text.strip():
            errs.append('第 %d 行（编号 %s）的译文是空的' % (ln, num))
            continue
        got[int(num)] = unesc(text)          # 同一编号出现多次时以最后一行为准
    return got, errs

def verify(items, out, layer):
    """-> (失败项, 提示项)"""
    fails, notes = [], []
    missing = [k for _n, k, _en in items if k not in out]
    if missing:
        fails.append('结果里缺 %d 个键: %s' % (len(missing), missing[:5]))
    extra = [k for k in out if k not in {k for _n, k, _en in items}]
    if extra:
        fails.append('结果里多出 %d 个键: %s' % (len(extra), extra[:5]))
    for n, k, en in items:
        zh = out.get(k)
        if zh is None:
            continue
        tag = '%03d %s' % (n, k)
        if zh == en:
            notes.append('%s: 译文与英文相同' % tag)
            continue
        if not struct_ok(en, zh):
            fails.append('%s: ICU 结构校验失败 | EN: %s | ZH: %s' % (tag, esc(en), esc(zh)))
        for kind, rule in string_issues(en, zh, layer, k):
            (fails if kind in ('typo', 'glossary') else notes).append(
                '%s: [%s] %s | EN: %s | ZH: %s' % (tag, kind, rule, esc(en)[:160], esc(zh)[:160]))
        if '你' in zh and '迷你' not in zh:
            notes.append('%s: 含「你」，面向用户的文案用「您」 | ZH: %s' % (tag, esc(zh)[:100]))
        if (en[:1].isspace(), en[-1:].isspace()) != (zh[:1].isspace(), zh[-1:].isspace()):
            notes.append('%s: 首尾空白与英文不一致 | EN: ⟅%s⟆ | ZH: ⟅%s⟆' % (tag, esc(en)[:80], esc(zh)[:80]))
        if re.search('[A-Za-z]{3}', en) and not re.search('[\u4e00-\u9fff]', zh):
            notes.append('%s: 译文里没有中文 | EN: %s | ZH: %s' % (tag, esc(en)[:100], esc(zh)[:100]))
    return fails, notes

def report(fails, notes, total):
    for m in notes:
        print('注意 ' + m)
    for m in fails:
        print('FAIL ' + m)
    if fails:
        print('RESULT: FAIL (%d)' % len(fails))
        return 1
    print('RESULT: PASS %d/%d 条全部通过' % (total, total))
    return 0

def write_out(name, out):
    """先写临时文件再改名，读它的其它进程不会读到写了一半的 JSON。"""
    os.makedirs(RESULTS, exist_ok=True)
    path = os.path.join(RESULTS, name + '.out.json')
    with open(path + '.tmp', 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    os.replace(path + '.tmp', path)

def read_out(name):
    path = os.path.join(RESULTS, name + '.out.json')
    if not os.path.isfile(path):
        sys.exit('还没有 %s，先运行 apply' % path)
    return json.load(open(path, encoding='utf-8'))

def listing(rows, path):
    os.makedirs(RESULTS, exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(''.join(rows))
    print('已写入 %s（%d 行）' % (path, len(rows)))

def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    cmd, name = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else '')
    if cmd == 'all':
        names = sorted(f[:-9] for f in os.listdir(RESULTS) if f.endswith('.out.json'))
        if not names:
            sys.exit('results/ 下还没有任何结果')
        rc = 0
        for nm in names:
            items, width = load_batch(nm)
            fails, notes = verify(items, read_out(nm), layer_of(nm))
            print('%s: %s' % (nm, ('FAIL (%d)' % len(fails)) if fails else 'PASS %d' % len(items)))
            for m in fails:
                print('  FAIL ' + m)
            rc |= bool(fails)
        print('RESULT: %s' % ('FAIL' if rc else 'PASS'))
        return rc
    if not re.fullmatch(r'batch-(%s)(-\d+)?(-changed)?' % LAYERS, name):
        sys.exit('批次名不对: %r' % name)
    items, width = load_batch(name)
    layer = layer_of(name)
    if cmd == 'show':
        index = precedents()
        listing(['%0*d\t%s\t%s\n' % (width, n, esc(en), reference(index, en)) for n, _k, en in items],
                os.path.join(RESULTS, name + '.src.txt'))
        return 0
    if cmd == 'apply':
        got, errs = read_tsv(os.path.join(RESULTS, name + '.tsv'), items)
        errs += ['缺编号 %s' % n for n, _k, _en in items if n not in got]
        if errs:
            for e in errs:
                print('FAIL ' + e)
            print('RESULT: FAIL (%d)' % len(errs))
            return 1
        out = {k: got[n] for n, k, _en in items}
        fails, notes = verify(items, out, layer)
        write_out(name, out)
        return report(fails, notes, len(items))
    out = read_out(name)
    if cmd == 'review':
        index = precedents()
        rows = ['%0*d\t%s\t%s\t%s\n' % (width, n, esc(en), reference(index, en), esc(out.get(k, '（缺）')))
                for n, k, en in items]
        listing(rows, os.path.join(RESULTS, name + '.review.txt'))
        fails, notes = verify(items, out, layer)
        return report(fails, notes, len(items))
    if cmd == 'fix':
        got, errs = read_tsv(os.path.join(RESULTS, name + '.fix.tsv'), items)
        if errs:
            for e in errs:
                print('FAIL ' + e)
            print('RESULT: FAIL (%d)' % len(errs))
            return 1
        for n, k, _en in items:
            if n in got:
                out[k] = got[n]
        fails, notes = verify(items, out, layer)
        write_out(name, out)
        print('已改 %d 条' % len(got))
        return report(fails, notes, len(items))
    if cmd == 'check':
        fails, notes = verify(items, out, layer)
        return report(fails, notes, len(items))
    sys.exit(__doc__)

if __name__ == '__main__':
    sys.exit(main())
