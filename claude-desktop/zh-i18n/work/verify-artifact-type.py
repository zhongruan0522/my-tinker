#!/usr/bin/env python3
# 验证 Artifact 编辑器层（app.asar 内 resources/frame/types/<类型>/）的部署结果，在 verify-deploy-5x.py 之后运行：
#   1. 每种带语言包的编辑器：部署的 zh-CN.js 与「脚本里提取的界面文案 + 仓库词典」应得的结果逐条相同
#   2. 把部署后的 index.html 与语言包导出到临时目录，用 Node 运行 index.html 里的语言包加载脚本
#      （appifact-loader-test.js）：语言清单里的每一种语言都取到自己的语言包
# 用法: ZH_RESOURCES=… python3 zh-i18n/work/verify-artifact-type.py     （需要 node；干跑验证链的一步）
import importlib.util, json, os, shutil, subprocess, sys, tempfile
from common5x import ROOT, WORK, LANG

RES = os.environ.get('ZH_RESOURCES') or sys.exit('需要环境变量 ZH_RESOURCES（部署后的 resources 目录）')
os.environ.setdefault('ZH_BACKUP', os.path.join(os.path.dirname(RES.rstrip('/')), '.zh-CN-backup'))
os.environ.setdefault('ZH_LANG', LANG)
sys.argv = ['install-linux.py']
spec = importlib.util.spec_from_file_location('inst', os.path.join(ROOT, 'install-linux.py'))
inst = importlib.util.module_from_spec(spec)
try:
    spec.loader.exec_module(inst)
except SystemExit:
    pass

data, header, data_start = inst.asar_open(os.path.join(RES, 'app.asar'))
layers = inst.artifact_type_layers(header)
if not layers:
    sys.exit('app.asar 里没有带语言包的 Artifact 编辑器，这一层无从验证')
dict_path = os.path.join(LANG, inst.AT_DICT)
at_dict = inst.load(dict_path) if os.path.exists(dict_path) else {}
tmp = tempfile.mkdtemp(prefix='artifact-type-verify-')      # 建在系统临时目录下：被中断时不会在仓库里留下残余
try:
    for name, base, i18n in layers:
        title = inst.artifact_type_title(data, data_start, header, base)
        en = inst.artifact_type_english(data, data_start, header, base)
        expect, translated, fell_back = inst.merge_dict(en, at_dict)
        zh = json.loads(inst._entry_bytes(data, data_start, inst.asar_find(header, base + '/artifact-type/i18n/' + inst.AT_LOCALE + '.js')).decode('utf-8'))
        if zh != expect:
            sys.exit('%s：部署的 zh-CN.js 与词典应得的结果不一致' % title)
        out = os.path.join(tmp, name, 'artifact-type')
        os.makedirs(os.path.join(out, 'i18n'))
        for fname, node in i18n['files'].items():
            if fname.endswith('.js'):
                with open(os.path.join(out, 'i18n', fname), 'wb') as f:
                    f.write(inst._entry_bytes(data, data_start, node))
        with open(os.path.join(tmp, name, 'index.html'), 'wb') as f:
            f.write(inst._entry_bytes(data, data_start, inst.asar_find(header, base + '/index.html')))
        print('Artifact 编辑器 %s：%d/%d 条界面文案已翻译（%d 条回退英文）' % (title, translated, len(en), fell_back))
        r = subprocess.run(['node', os.path.join(WORK, 'appifact-loader-test.js'), os.path.join(tmp, name, 'index.html'), os.path.join(out, 'i18n')],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
        print(r.stdout.rstrip())
        if r.returncode:
            sys.exit(r.stderr.rstrip() or 'appifact-loader-test.js 运行失败（退出码 %d）' % r.returncode)
finally:
    shutil.rmtree(tmp, ignore_errors=True)
print('✔ Artifact 编辑器层部署验证通过')
