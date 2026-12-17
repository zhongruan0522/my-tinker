#!/usr/bin/env python3
# 5.x 批次生成: diff-report-5x.json + Windows/官方复用剔除
#   每层两份批次:
#     batch-<层>[-NN]     新增键(未译)
#     batch-<层>-changed  英文原文有改动而 ID 未变的键, 按新原文重译;
#                         旧原文与旧译文写入 changed-reference-5x.json 供对照
#   用法: python3 make-batches-5x.py [层名]
#     不带参数: 清空 batches/ 后生成全部层；带层名: 只重建这一层的批次，其它层的批次文件原样保留
#     （其它层的批次还在翻译时，用带层名的方式给新层生成批次）
import os, sys
from common5x import WORK, LANG, paths_for, prev_ver, load, dump

P = paths_for()
P_OLD = paths_for(prev_ver(P['ver'])) if prev_ver(P['ver']) else None
REPORT = load(os.path.join(WORK, 'diff-report-5x.json'))
REUSE_FE = load(os.path.join(WORK, 'reuse-win-5x.json'))
REUSE_SH = load(os.path.join(WORK, 'reuse-win-shell-5x.json'))
REUSE_FS = load(os.path.join(WORK, 'reuse-win-fs-5x.json'))
OFFICIAL_SH = load(os.path.join(WORK, 'official-shell-zh-5x.json'))

FE_EN = load(os.path.join(P['ion_i18n'], 'en-US.json'))
SH_EN = load(os.path.join(P['app_i18n'], 'en-US.json'))
FS_EN = load(P['fs_en'])
DYN_EN = load(os.path.join(P['ion_i18n'], 'dynamic/en-US.json'))
AT_EN = load(P['at_en'])
AT_DICT = os.path.join(LANG, 'linux/artifact-type-dictionary.json')

def old_en_of(rel):
    """上一版资源 rel 的英文原文；没有上一版基线时为空映射"""
    path = os.path.join(WORK, rel.format(P_OLD['ver'])) if P_OLD else None
    return load(path) if path and os.path.exists(path) else {}

# 层 -> (报告里的名字, 本版英文, 上一版英文, 现有词典, 不进批次的键)
LAYERS = {
    'fe': ('frontend', FE_EN, old_en_of('ion-i18n-{}/i18n/en-US.json'),
           load(os.path.join(LANG, 'linux/dictionary.json')), REUSE_FE),
    'shell': ('desktop_shell', SH_EN, old_en_of('app-i18n-{}/resources/i18n/en-US.json'),
              load(os.path.join(LANG, 'linux/desktop-shell-dictionary.json')), dict(REUSE_SH, **OFFICIAL_SH)),
    'fs': ('frame_shell', FS_EN, old_en_of('frame-shell-en-{}.json'),
           load(os.path.join(LANG, 'linux/frame-shell-dictionary.json')), REUSE_FS),
    'dyn': ('dynamic', DYN_EN, old_en_of('ion-i18n-{}/i18n/dynamic/en-US.json'),
            load(os.path.join(LANG, 'dynamic/zh-CN.json')), {}),
    'at': ('artifact_type', AT_EN, old_en_of('artifact-type-en-{}.json'),
           load(AT_DICT) if os.path.exists(AT_DICT) else {}, {}),
}
ONLY = sys.argv[1] if len(sys.argv) > 1 else None
if ONLY is not None and ONLY not in LAYERS:
    sys.exit('没有这一层: %r（可选 %s）' % (ONLY, '、'.join(LAYERS)))

batches_dir = os.path.join(WORK, 'batches')
os.makedirs(batches_dir, exist_ok=True)
for f in os.listdir(batches_dir):
    if ONLY is None or f.startswith('batch-%s' % ONLY):
        os.remove(os.path.join(batches_dir, f))

def write_batch(name, data):
    if not data:
        print(name + ': 0 条（跳过）')
        return
    dump(os.path.join(batches_dir, name + '.json'), data)
    print(name + ': %d 条' % len(data))

def split_batches(prefix, data, target_size):
    keys = sorted(data)
    if not keys:
        print(prefix + ': 0 条（跳过）')
        return
    n = max(1, (len(keys) + target_size - 1) // target_size)
    per = (len(keys) + n - 1) // n
    width = max(2, len(str(n))) if n > 1 else 1
    for i in range(n):
        part = keys[i * per:(i + 1) * per]
        if part:
            name = f'{prefix}-{i + 1:0{width}d}' if n > 1 else prefix
            write_batch(name, {k: data[k] for k in part})

SINGLE_BATCH = {'shell', 'dyn'}                 # 条数少的层整层一批
DEDUPE_EN = {'at'}                              # 同一句英文对应多个 id 的层：批次里每种英文只留一个 id，合并时再按英文展开到其余 id
SPLIT_SIZE = {'fe': int(os.environ.get('BATCH_SIZE', '220')), 'fs': int(os.environ.get('FS_BATCH_SIZE', '150')),
              'at': int(os.environ.get('AT_BATCH_SIZE', '220'))}

reference_path = os.path.join(WORK, 'changed-reference-5x.json')
reference = load(reference_path) if ONLY is not None and os.path.exists(reference_path) else {}
for layer, (report_name, en, old_en, zh, excluded) in LAYERS.items():
    if ONLY is not None and layer != ONLY:
        continue
    rep = REPORT[report_name]
    fresh = {k: en[k] for k in rep['missing'] if k not in excluded}
    first = {}
    for k in sorted(fresh):
        first.setdefault(fresh[k], k)
    if layer in DEDUPE_EN:
        fresh = {k: fresh[k] for k in first.values()}
    if layer in SINGLE_BATCH:
        write_batch('batch-' + layer, fresh)
    else:
        split_batches('batch-' + layer, fresh, SPLIT_SIZE[layer])
    write_batch('batch-%s-changed' % layer, {k: en[k] for k in rep['changed_en']})
    reference[layer] = {k: {'en': en[k], 'old_en': old_en.get(k), 'old_zh': zh.get(k)} for k in rep['changed_en']}

dump(reference_path, reference)
print('复用: fe %d, shell %d, fs %d; 官方壳 %d 条将经 merge 直接并入; 原文改动参考 %d 条'
      % (len(REUSE_FE), len(REUSE_SH), len(REUSE_FS), len(OFFICIAL_SH),
         sum(len(v) for v in reference.values())))
