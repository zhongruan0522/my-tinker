#!/usr/bin/env python3
"""查现有译法。

    python3 term-lookup.py <英文词或短语> [条数上限=24]      列出英文里含该词组的已译条目（完全相同的在前）
    python3 term-lookup.py --similar "<英文句子>" [条数=6]    列出用词最接近的已译条目

查找不区分大小写；同一对配对只列一次并标注次数。batch-tool.py 用 --similar 背后的同一份索引，给每条待译文案
附上可参考的现有译法。
配对来源：本版 en-US 与各层词典（已译批次的结果覆盖词典里的同名键）、官方壳 zh-Hans、
Windows 词典（按键取前端 en-US 的英文）；Artifact 编辑器层的英文取自 work/artifact-type-en-<版本>.json。"""
import glob, os, re, sys
from collections import Counter, defaultdict
from common5x import LANG, WORK, paths_for, load

def pairs():
    P = paths_for()
    fe_en = load(os.path.join(P['ion_i18n'], 'en-US.json'))
    out = []

    def add(en_map, zh_maps, official=False):
        merged = {}
        for zh_map in zh_maps:
            merged.update(zh_map)
        for k, zh in merged.items():
            if k in en_map and isinstance(zh, str) and zh != en_map[k]:
                out.append((en_map[k], zh, official))

    results = lambda prefix: [load(p) for p in sorted(glob.glob(os.path.join(WORK, 'results', prefix + '*.out.json')))]
    add(fe_en, [load(os.path.join(LANG, 'linux/dictionary.json'))] + results('batch-fe'))
    add(load(os.path.join(P['app_i18n'], 'en-US.json')),
        [load(os.path.join(LANG, 'linux/desktop-shell-dictionary.json'))] + results('batch-shell'))
    add(load(os.path.join(P['app_i18n'], 'en-US.json')), [load(os.path.join(P['app_i18n'], 'zh-Hans.json'))], official=True)
    add(load(P['fs_en']), [load(os.path.join(LANG, 'linux/frame-shell-dictionary.json'))] + results('batch-fs'))
    add(load(os.path.join(P['ion_i18n'], 'dynamic/en-US.json')),
        [load(os.path.join(LANG, 'dynamic/zh-CN.json'))] + results('batch-dyn'))
    add(fe_en, [load(os.path.join(LANG, 'zh-CN.json'))])
    at_dict = os.path.join(LANG, 'linux/artifact-type-dictionary.json')
    add(load(P['at_en']), [load(at_dict) if os.path.exists(at_dict) else {}] + results('batch-at'))
    return out

STOP = set('''a an the to of in on for and or your you ye re ve ll d m is are was were be been being this that these those it its
with from at by as s t not no nor can will would could should shall may might must do does did done have has had
if then else than so there here when while before after into about over under up down out off all any each more most
some other such only own same too very just also how what which who whom whose why where'''.split())
TOKEN_RE = re.compile(r"[a-z][a-z']+")

def tokens(text):
    return [t for t in TOKEN_RE.findall(text.lower()) if t not in STOP]

class Precedents:
    """现有「英文 -> 中文」配对的索引。"""
    def __init__(self):
        count = Counter(pairs())
        self.zh_of = defaultdict(Counter)          # 英文 -> (译文 -> 次数)
        for (en, zh, _official), n in count.items():
            self.zh_of[en][zh] += n
        self.ens = list(self.zh_of)
        self.words = [set(tokens(en)) for en in self.ens]
        self.index = defaultdict(list)
        for i, ws in enumerate(self.words):
            for w in ws:
                self.index[w].append(i)

    def lookup(self, query, limit):
        """英文完全等于 query 的在前，其余为包含 query 的，英文短的在前 -> [(英文, 译文, 次数)]"""
        q = query.strip().lower()
        exact = [(en, c.most_common(1)[0][0], n) for en, c in self.zh_of.items() if en.lower() == q for n in (sum(c.values()),)]
        part = [(en, c.most_common(1)[0][0], sum(c.values())) for en, c in self.zh_of.items()
                if q in en.lower() and en.lower() != q]
        part.sort(key=lambda h: (len(h[0]), h[0]))
        return exact + part

    def similar(self, text, n):
        """与 text 用词最接近的至多 n 条 -> [(英文, 译文)]：按共有词的 Jaccard 相似度排序，同分时英文短的在前"""
        ws = set(tokens(text))
        if not ws:
            return []
        shared = Counter()
        for w in ws:
            for i in self.index[w]:
                shared[i] += 1
        scored = []
        for i, k in shared.items():
            if k < 2 and len(ws) > 1:
                continue
            score = k / (len(ws) + len(self.words[i]) - k)
            if score >= 0.2:
                scored.append((-score, len(self.ens[i]), i))
        scored.sort()
        return [(self.ens[i], self.zh_of[self.ens[i]].most_common(1)[0][0]) for _s, _l, i in scored[:n]]

def main():
    if len(sys.argv) < 2 or not sys.argv[1].strip():
        sys.exit(__doc__)
    index = Precedents()
    if sys.argv[1] == '--similar':
        text = sys.argv[2] if len(sys.argv) > 2 else ''
        for en, zh in index.similar(text, int(sys.argv[3]) if len(sys.argv) > 3 else 6):
            print('%s\t← %s' % (zh, en.replace('\n', '\\n')))
        return
    limit = int(sys.argv[2]) if len(sys.argv) > 2 else 24
    rows = index.lookup(sys.argv[1], limit)
    for en, zh, n in rows[:limit]:
        print('%s%s\t← %s' % (zh, '' if n == 1 else '  (×%d)' % n, en.replace('\n', '\\n')))
    if len(rows) > limit:
        print('…另有 %d 条，换个更具体的词组' % (len(rows) - limit))
    if not rows:
        print('没有找到含「%s」的已译条目' % sys.argv[1])

if __name__ == '__main__':
    main()
