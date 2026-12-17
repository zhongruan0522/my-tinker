#!/usr/bin/env python3
"""校验已成型的批次结果：python3 check-batch.py <batch.json> <out.json>

给直接读写 JSON 的场合用；校验内容与 batch-tool.py 是同一份（键集、ICU 结构、错别字、术语规范）。"""
import importlib.util, json, os, sys
from common5x import WORK

def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    spec = importlib.util.spec_from_file_location('batch_tool', os.path.join(WORK, 'batch-tool.py'))
    tool = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tool)
    src = json.load(open(sys.argv[1], encoding='utf-8'))
    out = json.load(open(sys.argv[2], encoding='utf-8'))
    items = [(i + 1, k, str(src[k])) for i, k in enumerate(sorted(src))]
    fails, notes = tool.verify(items, out, tool.layer_of(os.path.basename(sys.argv[1])[:-5]))
    sys.exit(tool.report(fails, notes, len(items)))

if __name__ == '__main__':
    main()
