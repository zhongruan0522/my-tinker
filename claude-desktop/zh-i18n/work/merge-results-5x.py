#!/usr/bin/env python3
# 5.x 合并: 死键清理 + 批次/TM复用/Windows复用/官方壳合并
import glob, os
from common5x import ROOT, WORK, LANG, paths_for, load, dump

REPORT = load(os.path.join(WORK, 'diff-report-5x.json'))

def batch_sources(prefix):
    out = {}
    for p in sorted(glob.glob(os.path.join(WORK, 'batches', f'tm-{prefix}*.json'))):
        out.update(load(p))
    for p in sorted(glob.glob(os.path.join(WORK, 'results', f'{prefix}*.out.json'))):
        out.update(load(p))
    return out

def write_and_report(path, obj):
    dump(path, obj)
    print('%s: %d 键' % (os.path.relpath(path, ROOT), len(obj)))

def drop_dead(obj, keys):
    for k in keys:
        obj.pop(k, None)

# 前端: 死键 + Windows复用 + TM/翻译批次(含原文改动键的重译)
fe_path = os.path.join(LANG, 'linux/dictionary.json')
fe = load(fe_path)
fe_dead = REPORT['frontend']['dead']
drop_dead(fe, fe_dead)
fe_before = len(fe)
fe.update(load(os.path.join(WORK, 'reuse-win-5x.json')))
fe.update(batch_sources('batch-fe'))
write_and_report(fe_path, fe)
print('  前端: 移除死键 %d，新增 %d' % (len(fe_dead), len(fe) - fe_before))

# 桌面壳: 死键 + TM/翻译批次 + Windows复用 + 官方 zh-Hans(最后并入 = 优先级最高)
sh_path = os.path.join(LANG, 'linux/desktop-shell-dictionary.json')
sh = load(sh_path)
sh_dead = REPORT['desktop_shell']['dead']
drop_dead(sh, sh_dead)
sh_before = len(sh)
sh.update(batch_sources('batch-shell'))
sh.update(load(os.path.join(WORK, 'reuse-win-shell-5x.json')))
official = load(os.path.join(WORK, 'official-shell-zh-5x.json'))
sh.update(official)
write_and_report(sh_path, sh)
print('  桌面壳: 移除死键 %d，新增 %d（官方 zh-Hans 并入 %d 条）' % (len(sh_dead), len(sh) - sh_before, len(official)))

# frame-shell: 死键 + Windows复用 + TM/翻译批次 + 与前端同 ID 的键沿用前端译文
#   （id 是原文的内容哈希，外壳的英文包若滞后于前端词典，以前端这一版的译文为准）
fs_path = os.path.join(LANG, 'linux/frame-shell-dictionary.json')
fs = load(fs_path)
fs_dead = REPORT['frame_shell']['dead']
drop_dead(fs, fs_dead)
fs_before = len(fs)
fs.update(load(os.path.join(WORK, 'reuse-win-fs-5x.json')))
fs.update(batch_sources('batch-fs'))
carried = [k for k in REPORT['frame_shell']['missing'] if k not in fs and k in fe]
for k in carried:
    fs[k] = fe[k]
write_and_report(fs_path, fs)
print('  frame-shell: 移除死键 %d，新增 %d（其中沿用前端译文 %d 条）' % (len(fs_dead), len(fs) - fs_before, len(carried)))

# dynamic: 死键 + TM/翻译批次
dyn_path = os.path.join(LANG, 'dynamic/zh-CN.json')
dyn = load(dyn_path)
dyn_dead = REPORT['dynamic']['dead']
drop_dead(dyn, dyn_dead)
dyn_before = len(dyn)
dyn.update(batch_sources('batch-dyn'))
write_and_report(dyn_path, dyn)
print('  dynamic: 移除死键 %d，新增 %d' % (len(dyn_dead), len(dyn) - dyn_before))

# artifact-type（Design / Slides 等 Artifact 编辑器）: 死键 + TM/翻译批次，再按英文展开到批次里没出现的同英文 id
at_en = load(paths_for()['at_en'])
at_path = os.path.join(LANG, 'linux/artifact-type-dictionary.json')
at = load(at_path) if os.path.exists(at_path) else {}
at_dead = REPORT['artifact_type']['dead']
drop_dead(at, at_dead)
at_before = len(at)
at.update(batch_sources('batch-at'))
by_en = {}
for k, zh in at.items():
    if k in at_en and zh != at_en[k]:
        by_en.setdefault(at_en[k], zh)
expanded = {k: by_en[e] for k, e in at_en.items() if k not in at and e in by_en}
at.update(expanded)
write_and_report(at_path, at)
print('  artifact-type: 移除死键 %d，新增 %d（其中按英文展开 %d）' % (len(at_dead), len(at) - at_before, len(expanded)))

# overrides: 死键 + 结构失效键清理; 原文改动后重译的键与主词典取同一译文
ov_path = os.path.join(LANG, 'linux/overrides.json')
ov = load(ov_path)
ov_drop = sorted(set(REPORT['overrides_dead']) | set(REPORT.get('overrides_struct_fail', [])))
drop_dead(ov, ov_drop)
retranslated = {k: v for k, v in batch_sources('batch-fe-changed').items() if k in ov and fe.get(k) == v}
ov.update(retranslated)
write_and_report(ov_path, ov)
print('  overrides: 移除死键/失效键 %d，随重译同步 %d' % (len(ov_drop), len(retranslated)))
