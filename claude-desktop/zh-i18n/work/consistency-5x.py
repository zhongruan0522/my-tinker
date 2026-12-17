#!/usr/bin/env python3
# 同英文多译法：五层词典里英文完全相同、中文不止一种的条目
#   python3 consistency-5x.py report          列出全部
#   python3 consistency-5x.py report --new    只列含新译法的组（新译法 = HEAD 提交的词典里没有的「英文 → 译文」）
# 两种方式都生成 consistency-report-5x.tsv（一组一行）与同名 .json（组成员明细）：
#   官方 zh-Hans 的桌面壳译文带 * 标记，新译法以 + 开头
#   python3 consistency-5x.py apply           按 consistency-fix-5x.tsv 的裁定改写各层词典
# 裁定文件每行「组的序号<TAB>选定的译文」，译文必须是这一组里已有的译法；没有写进裁定文件的组保持原样
# （语境不同、应当分译的）。apply 不会改写官方译文。
import os, subprocess, sys
from collections import OrderedDict
from common5x import LANG, WORK, paths_for, load, dump, struct_ok

P = paths_for()
OFFICIAL = load(os.path.join(WORK, 'official-shell-zh-5x.json'))
# 层名, 英文, 词典（相对 LANG）
LAYERS = [
    ('frontend', os.path.join(P['ion_i18n'], 'en-US.json'), 'linux/dictionary.json'),
    ('shell', os.path.join(P['app_i18n'], 'en-US.json'), 'linux/desktop-shell-dictionary.json'),
    ('frame-shell', P['fs_en'], 'linux/frame-shell-dictionary.json'),
    ('dynamic', os.path.join(P['ion_i18n'], 'dynamic/en-US.json'), 'dynamic/zh-CN.json'),
    ('artifact-type', P['at_en'], 'linux/artifact-type-dictionary.json'),
]
REPORT_TSV = os.path.join(WORK, 'consistency-report-5x.tsv')
REPORT_JSON = os.path.join(WORK, 'consistency-report-5x.json')
FIX_TSV = os.path.join(WORK, 'consistency-fix-5x.tsv')


def at_head(rel):
    """HEAD 提交里的词典；这一层在 HEAD 里还没有时为空"""
    out = subprocess.run(['git', '-C', LANG, 'show', 'HEAD:./' + rel], capture_output=True, check=False)
    if out.returncode != 0:
        if subprocess.run(['git', '-C', LANG, 'cat-file', '-e', 'HEAD:./' + rel], capture_output=True, check=False).returncode != 0:
            return {}
        sys.exit(out.stderr.decode('utf-8', 'replace'))
    import json
    return json.loads(out.stdout.decode('utf-8'))


def translated(en, zh):
    """-> [(键, 英文, 译文)]，只取有译文且译文不等于英文的"""
    return [(k, text, zh[k]) for k, text in en.items()
            if isinstance(zh.get(k), str) and zh[k].strip() and zh[k] != text]


def report(only_new):
    seen, base = OrderedDict(), set()
    for name, en_path, rel in LAYERS:
        en = load(en_path)
        path = os.path.join(LANG, rel)
        zh = load(path) if os.path.exists(path) else {}
        if only_new:
            base.update((text, tr) for _, text, tr in translated(en, at_head(rel)))
        for k, text, tr in translated(en, zh):
            seen.setdefault(text, OrderedDict()).setdefault(tr, []).append((name, k, name == 'shell' and k in OFFICIAL))
    rows = []
    for text, variants in seen.items():
        if len(variants) < 2:
            continue
        if only_new and all((text, zh) in base for zh in variants):
            continue
        ordered = sorted(variants.items(), key=lambda kv: (-len(kv[1]), kv[0]))
        rows.append({'n': len(rows) + 1, 'en': text, 'variants': [
            {'zh': zh, 'official': any(o for _, _, o in keys), 'new': (text, zh) not in base,
             'members': [{'layer': layer, 'key': k} for layer, k, _ in keys]} for zh, keys in ordered]})
    with open(REPORT_TSV, 'w', encoding='utf-8') as f:
        for r in rows:
            cells = [str(r['n']), r['en']] + [
                ('+' if v['new'] else '') + v['zh'] + ('*' if v['official'] else '') for v in r['variants']]
            f.write('\t'.join(c.replace('\t', ' ').replace('\n', '\\n') for c in cells) + '\n')
    dump(REPORT_JSON, rows)
    sizes = {}
    for r in rows:
        sizes[len(r['variants'])] = sizes.get(len(r['variants']), 0) + 1
    print('同英文多译法%s %d 组（译法种数分布: %s），报告: %s' % (
        '（含新译法）' if only_new else '', len(rows),
        '、'.join('%d 种 %d 组' % kv for kv in sorted(sizes.items())), os.path.relpath(REPORT_TSV, WORK)))


def apply():
    rows = {r['n']: r for r in load(REPORT_JSON)}
    decided = OrderedDict()
    with open(FIX_TSV, encoding='utf-8') as f:
        for lineno, line in enumerate(f, 1):
            line = line.rstrip('\n')
            if not line.strip():
                continue
            n, _, zh = line.partition('\t')
            if not n.isdigit() or int(n) not in rows:
                sys.exit('第 %d 行: 没有第 %s 组' % (lineno, n))
            n = int(n)
            if zh not in [v['zh'] for v in rows[n]['variants']]:
                sys.exit('第 %d 行: 「%s」不是第 %d 组里已有的译法' % (lineno, zh, n))
            decided[n] = zh
    for name, en_path, rel in LAYERS:
        en, path = load(en_path), os.path.join(LANG, rel)
        if not os.path.exists(path):
            continue
        zh_dict = load(path)
        changed = 0
        for n, target in decided.items():
            for v in rows[n]['variants']:
                if v['zh'] == target:
                    continue
                for m in v['members']:
                    if m['layer'] != name:
                        continue
                    if name == 'shell' and m['key'] in OFFICIAL:
                        sys.exit('第 %d 组: 官方译文「%s」不改写，裁定请选带 * 的译法' % (n, v['zh']))
                    if not struct_ok(en[m['key']], target):
                        sys.exit('第 %d 组: 「%s」与英文的 ICU 结构不一致，不能用于 %s' % (n, target, m['key']))
                    zh_dict[m['key']] = target
                    changed += 1
        if changed:
            dump(path, zh_dict)
        print('%s: 改写 %d 条' % (rel, changed))
    print('已按裁定统一 %d 组；未裁定的 %d 组保持原样' % (len(decided), len(rows) - len(decided)))


if sys.argv[1:] == ['report']:
    report(False)
elif sys.argv[1:] == ['report', '--new']:
    report(True)
elif sys.argv[1:] == ['apply']:
    apply()
else:
    sys.exit('用法: consistency-5x.py report [--new]|apply')
