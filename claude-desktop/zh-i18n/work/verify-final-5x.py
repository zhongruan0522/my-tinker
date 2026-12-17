#!/usr/bin/env python3
# 最终校验: 各层词典 vs 当前解包版本的官方英文（零死键、零缺失、零 ICU/标签结构错误），
# 并核对英文原文有改动而 ID 未变的键已是按新原文重译的译文
import glob, os, sys
from common5x import LANG, WORK, paths_for, load, struct_ok

P = paths_for()
print('校验目标版本:', P['ver'])

REPORT_PATH = os.path.join(WORK, 'diff-report-5x.json')
if not os.path.exists(REPORT_PATH):
    sys.exit('缺少 %s，请先运行 analyze-diff-5x.py' % os.path.relpath(REPORT_PATH, WORK))
REPORT = load(REPORT_PATH)

errors = 0

def check(name, en_map, dict_path):
    global errors
    zh = load(dict_path)
    missing = [k for k in en_map if k not in zh]
    dead = [k for k in zh if k not in en_map]
    fail = [k for k in en_map if k in zh and zh[k] != en_map[k] and not struct_ok(en_map[k], zh[k])]
    eq = [k for k in en_map if k in zh and zh[k] == en_map[k]]
    print('%s: en=%d dict=%d 未译=%d 死键=%d 结构失败=%d 与英文相同=%d'
          % (name, len(en_map), len(zh), len(missing), len(dead), len(fail), len(eq)))
    if missing[:5]:
        print('  未译样例:', missing[:5])
    if fail[:5]:
        print('  结构失败样例:', fail[:5])
    if missing or dead or fail:
        errors += len(missing) + len(dead) + len(fail)
    return zh

def check_retranslated(name, layer, report_name, zh):
    """原文改动的键: 词典里的译文必须就是重译结果（翻译记忆复用或重译批次；旧译文对不上新原文）"""
    global errors
    changed = REPORT[report_name]['changed_en']
    retranslated = {}
    for pattern in (os.path.join(WORK, 'batches', f'tm-batch-{layer}-changed*.json'),
                    os.path.join(WORK, 'results', f'batch-{layer}-changed*.out.json')):
        for p in sorted(glob.glob(pattern)):
            retranslated.update(load(p))
    pending = [k for k in changed if k not in retranslated]
    stale = [k for k in changed if k in retranslated and zh.get(k) != retranslated[k]]
    print('%s: 原文改动 %d 键，未重译 %d，词典未并入重译结果 %d' % (name, len(changed), len(pending), len(stale)))
    errors += len(pending) + len(stale)

FE_EN = load(os.path.join(P['ion_i18n'], 'en-US.json'))
SH_EN = load(os.path.join(P['app_i18n'], 'en-US.json'))
FS_EN = load(P['fs_en'])
DYN_EN = load(os.path.join(P['ion_i18n'], 'dynamic/en-US.json'))
AT_EN = load(P['at_en'])

for name, layer, report_name, en, dict_path in (
    ('前端', 'fe', 'frontend', FE_EN, 'linux/dictionary.json'),
    ('桌面壳', 'shell', 'desktop_shell', SH_EN, 'linux/desktop-shell-dictionary.json'),
    ('frame-shell', 'fs', 'frame_shell', FS_EN, 'linux/frame-shell-dictionary.json'),
    ('dynamic', 'dyn', 'dynamic', DYN_EN, 'dynamic/zh-CN.json'),
    ('Artifact 编辑器', 'at', 'artifact_type', AT_EN, 'linux/artifact-type-dictionary.json'),
):
    check_retranslated(name, layer, report_name, check(name, en, os.path.join(LANG, dict_path)))

ov = load(os.path.join(LANG, 'linux/overrides.json'))
fe = load(os.path.join(LANG, 'linux/dictionary.json'))
ov_dead = [k for k in ov if k not in FE_EN]
ov_fail = [k for k in ov if k in FE_EN and ov[k] != FE_EN[k] and not struct_ok(FE_EN[k], ov[k])]
ov_diff = [k for k in ov if k in fe and ov[k] != fe[k]]
print('overrides: %d 键, 死键 %d, 结构失败 %d, 与主词典不一致 %d' % (len(ov), len(ov_dead), len(ov_fail), len(ov_diff)))
errors += len(ov_dead) + len(ov_fail) + len(ov_diff)

if errors:
    sys.exit(1)
print('✔ 各层词典全量校验通过')
