#!/usr/bin/env python3
# 提取 Artifact 编辑器层（app.asar 内 resources/frame/types/<类型>/artifact-type）的英文原文：
#   {消息 id: defaultMessage}，各编辑器合并（同一个 id 在各编辑器里英文相同）
# 用法: python3 zh-i18n/work/extract-artifact-type-en.py [版本]
#   与安装器用同一个提取函数（install-linux.py 的 artifact_type_english），并逐键核对官方语言包：
#   官方语言包里的每个 id 都必须提取到，否则退出码 1。输出 work/artifact-type-en-<版本>.json
import importlib.util, json, os, sys
from common5x import ROOT, WORK, paths_for, dump

P = paths_for(sys.argv[1] if len(sys.argv) > 1 else None)
os.environ['ZH_RESOURCES'] = os.path.join(WORK, 'audit-不存在的目录')      # 只读：确保安装器拿不到任何可写路径
os.environ.setdefault('ZH_BACKUP', os.path.join(WORK, 'audit-不存在的备份'))
os.environ.setdefault('ZH_LANG', os.path.join(ROOT, 'language/zh-CN'))
sys.argv = ['install-linux.py']
spec = importlib.util.spec_from_file_location('inst', os.path.join(ROOT, 'install-linux.py'))
inst = importlib.util.module_from_spec(spec)
try:
    spec.loader.exec_module(inst)
except SystemExit:
    pass

data, header, data_start = inst.asar_open(os.path.join(P['deb_res'], 'app.asar'))
messages, bad = {}, 0
for name, base, i18n in inst.artifact_type_layers(header):
    title = inst.artifact_type_title(data, data_start, header, base)
    en = inst.artifact_type_english(data, data_start, header, base)
    official = set()
    for fname, node in sorted(i18n['files'].items()):
        if fname.endswith('.js'):
            official |= set(json.loads(inst._entry_bytes(data, data_start, node).decode('utf-8')))
    missing = sorted(official - set(en))
    print('%s（%s）：%d 条界面文案；官方语言包 %d 种语言共 %d 个 id，未提取到 %d，官方语言包之外的 %d'
          % (title, name, len(en), sum(1 for f in i18n['files'] if f.endswith('.js')), len(official), len(missing), len(set(en) - official)))
    for k in missing[:10]:
        print('  ✗ 官方语言包里有、脚本里没提取到: %s' % k)
    bad += len(missing)
    for k, v in en.items():
        if k in messages and messages[k] != v:
            raise SystemExit('%s 与其它编辑器的 %s 英文原文不同：%r 与 %r' % (name, k, messages[k], v))
        messages[k] = v
dump(P['at_en'], messages)
print('合计 %d 条 -> %s' % (len(messages), os.path.relpath(P['at_en'], WORK)))
sys.exit(1 if bad else 0)
