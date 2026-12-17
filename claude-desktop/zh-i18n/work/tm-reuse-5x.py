#!/usr/bin/env python3
# 按英文原文值做翻译记忆复用: 对批次中英文原文相同的键直接复用已有译文, 剩余写回原批次供翻译
# (支持多轮运行, 例如先译 fe 再复用给 fs)。翻译记忆的来源, 后写的覆盖先写的:
#   上一版的死键(换了 ID 而原文没变) -> 现有词典 -> 已译批次 -> 官方壳 zh-Hans
# 英文原文有改动(changed)的键, 重译完成之前不进记忆: 旧译文对不上新原文
# 用法: python3 tm-reuse-5x.py [层名]   不带层名处理全部批次; 带层名只处理这一层的批次(其它层还在翻译时用)
import glob, os, sys
from common5x import WORK, LANG, current_ver, prev_ver, paths_for, load, dump, struct_ok

VER = current_ver()
OLD_VER = prev_ver(VER)
P = paths_for(VER)
REPORT = load(os.path.join(WORK, 'diff-report-5x.json'))
FE_EN = load(os.path.join(P['ion_i18n'], 'en-US.json'))
SH_EN = load(os.path.join(P['app_i18n'], 'en-US.json'))
FS_EN = load(P['fs_en'])
DYN_EN = load(os.path.join(P['ion_i18n'], 'dynamic/en-US.json'))
ZH_OFF = load(os.path.join(P['app_i18n'], 'zh-Hans.json'))
AT_DICT = os.path.join(LANG, 'linux/artifact-type-dictionary.json')

# 层 -> (本版英文, 现有词典, 报告里的名字, 批次名前缀, 上一版英文在 work/ 下的路径)
LAYERS = {
    'fe': (FE_EN, load(os.path.join(LANG, 'linux/dictionary.json')), 'frontend', 'batch-fe',
           'ion-i18n-{}/i18n/en-US.json'),
    'shell': (SH_EN, load(os.path.join(LANG, 'linux/desktop-shell-dictionary.json')), 'desktop_shell', 'batch-shell',
              'app-i18n-{}/resources/i18n/en-US.json'),
    'fs': (FS_EN, load(os.path.join(LANG, 'linux/frame-shell-dictionary.json')), 'frame_shell', 'batch-fs',
           'frame-shell-en-{}.json'),
    'dyn': (DYN_EN, load(os.path.join(LANG, 'dynamic/zh-CN.json')), 'dynamic', 'batch-dyn',
            'ion-i18n-{}/i18n/dynamic/en-US.json'),
    'at': (load(P['at_en']), load(AT_DICT) if os.path.exists(AT_DICT) else {}, 'artifact_type', 'batch-at',
           'artifact-type-en-{}.json'),
}
ONLY = sys.argv[1] if len(sys.argv) > 1 else None
if ONLY is not None and ONLY not in LAYERS:
    sys.exit('没有这一层: %r（可选 %s）' % (ONLY, '、'.join(LAYERS)))

def build_tm(en_map, zh_map):
    tm = {}
    for k, zh in zh_map.items():
        en = en_map.get(k)
        if en is None or zh == en or not struct_ok(en, zh):
            continue
        tm.setdefault(en, zh)
    return tm

def translated(prefix):
    """已译批次的结果"""
    out = {}
    for p in sorted(glob.glob(os.path.join(WORK, 'results', f'{prefix}*.out.json'))):
        out.update(load(p))
    return out

def old_en_of(rel):
    """上一版资源 rel 的英文原文；没有上一版基线时为空映射"""
    path = os.path.join(WORK, rel.format(OLD_VER)) if OLD_VER else None
    return load(path) if path and os.path.exists(path) else {}

tm = {}
for layer, (en, zh, name, prefix, rel) in LAYERS.items():
    if ONLY is not None and layer != ONLY:
        continue
    old = old_en_of(rel)
    # 上一版的死键: 换了 ID 而原文没变的新键沿用译文
    tm.update(build_tm(old, {k: v for k, v in zh.items() if k in old and k not in en}))
    changed = REPORT[name]['changed_en']
    live = {k: v for k, v in zh.items() if k not in changed}
    live.update({k: v for k, v in translated(prefix + '-changed').items() if k in changed})
    tm.update(build_tm(en, live))
    tm.update(build_tm(en, translated(prefix)))      # 已译批次, 含跨层复用(如 fs 复用 fe 的新译)
tm.update(build_tm(SH_EN, ZH_OFF))                  # 官方壳优先级最高, 后写覆盖

batches_dir = os.path.join(WORK, 'batches')
os.makedirs(batches_dir, exist_ok=True)
stats = {}
for name in sorted(os.listdir(batches_dir)):
    if not name.endswith('.json') or name.startswith('tm-'):
        continue
    if ONLY is not None and not name.startswith('batch-%s' % ONLY):
        continue
    out_path = os.path.join(WORK, 'results', name[:-5] + '.out.json')
    if os.path.exists(out_path):
        continue
    bpath = os.path.join(batches_dir, name)
    batch = load(bpath)
    hit, rest = {}, {}
    for k, en in batch.items():
        zh = tm.get(en)
        if zh is not None and struct_ok(en, zh):
            hit[k] = zh
        else:
            rest[k] = en
    if hit:
        tm_path = os.path.join(batches_dir, 'tm-%s.json' % name[:-5])
        prev_hit = load(tm_path) if os.path.exists(tm_path) else {}
        prev_hit.update(hit)
        dump(tm_path, prev_hit)
    dump(bpath, rest)
    stats[name] = (len(batch), len(hit), len(rest))
    print('%s: %d -> TM复用 %d, 待译 %d' % (name, len(batch), len(hit), len(rest)))

total_rest = sum(v[2] for v in stats.values())
print('总待译: %d' % total_rest)
