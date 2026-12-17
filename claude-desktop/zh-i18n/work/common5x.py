#!/usr/bin/env python3
# 5.x/6.x 同步脚本公共助手：路径解析、最新解包版本自动探测、ICU MessageFormat 结构校验
import glob, json, os, re

WORK = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WORK)
LANG = os.path.join(ROOT, 'language/zh-CN')

def ver_key(v):
    return [int(p) if p.isdigit() else p for p in re.split(r'[._-]', v)]

def detect_versions():
    vers = set()
    for prefix in ('ion-i18n-', 'deb-', 'app-i18n-', 'app-frame-shell-', 'frame-shell-en-', 'artifact-type-en-'):
        for p in glob.glob(os.path.join(WORK, prefix + '*')):
            v = os.path.basename(p)[len(prefix):].removesuffix('.json')
            if re.match(r'^\d+\.', v):
                vers.add(v)
    return sorted(vers, key=ver_key)

def current_ver():
    env = os.environ.get('CLAUDE_VER', '').strip()
    if env:
        return env
    vers = detect_versions()
    if not vers:
        raise SystemExit('未在 zh-i18n/work/ 下检测到解包版本，请先运行 python3 zh-i18n/work/unpack-deb.py')
    return vers[-1]

def prev_ver(cur=None):
    env = os.environ.get('CLAUDE_OLD_VER', '').strip()
    if env:
        return env
    cur = cur or current_ver()
    vers = [v for v in detect_versions() if v != cur]
    return vers[-1] if vers else ''

def paths_for(ver=None):
    v = ver or current_ver()
    return {
        'ver': v,
        'deb_dir': os.path.join(WORK, f'deb-{v}'),
        'deb_res': os.path.join(WORK, f'deb-{v}/usr/lib/claude-desktop/resources'),
        'ion_i18n': os.path.join(WORK, f'ion-i18n-{v}/i18n'),
        'app_i18n': os.path.join(WORK, f'app-i18n-{v}/resources/i18n'),
        'app_fs': os.path.join(WORK, f'app-frame-shell-{v}/resources/frame/shell'),
        'fs_en': os.path.join(WORK, f'frame-shell-en-{v}.json'),
        'at_en': os.path.join(WORK, f'artifact-type-en-{v}.json'),
    }

def load(p):
    with open(p, encoding='utf-8') as f:
        return json.load(f)

def dump(p, obj):
    os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)

# ---------- ICU MessageFormat 结构校验（兼容中文官方 zh-Hans 复数简化写法） ----------
_TAG_RE = re.compile(r'</?[A-Za-z][A-Za-z0-9_.-]*(?:\s*/)?\s*>')

def _parse_icu_block(s, start):
    n = len(s)
    i = start + 1
    while i < n and s[i].isspace():
        i += 1
    m_var = re.match(r'[A-Za-z_][A-Za-z0-9_.-]*', s[i:])
    if not m_var:
        return None
    var = m_var.group(0)
    i += len(var)
    while i < n and s[i].isspace():
        i += 1
    if i >= n:
        return None
    if s[i] == '}':
        return i + 1, {'var': var, 'kind': 'plain', 'branches': {}}
    if s[i] != ',':
        return None
    i += 1
    while i < n and s[i].isspace():
        i += 1
    m_type = re.match(r'[A-Za-z_][A-Za-z0-9_.-]*', s[i:])
    if not m_type:
        return None
    ftype = m_type.group(0)
    i += len(ftype)
    while i < n and s[i].isspace():
        i += 1
    if ftype not in ('plural', 'selectordinal', 'select'):
        depth = 1
        in_q = False
        while i < n and depth > 0:
            ch = s[i]
            if ch == "'":
                if i + 1 < n and s[i + 1] == "'":
                    i += 2; continue
                elif not in_q and i + 1 < n and s[i + 1] in '{}#':
                    in_q = True
                elif in_q:
                    in_q = False
            elif not in_q:
                if ch == '{': depth += 1
                elif ch == '}': depth -= 1
            i += 1
        if depth != 0:
            return None
        return i, {'var': var, 'kind': ftype, 'branches': {}}

    if i >= n or s[i] != ',':
        return None
    i += 1
    branches = {}
    while i < n:
        while i < n and s[i].isspace():
            i += 1
        if i >= n:
            return None
        if s[i] == '}':
            return i + 1, {'var': var, 'kind': ftype, 'branches': branches}
        if ftype in ('plural', 'selectordinal') and s[i:].startswith('offset:'):
            m_off = re.match(r'offset:\s*-?\d+', s[i:])
            if not m_off:
                return None
            i += len(m_off.group(0))
            continue
        m_key = re.match(r'[^\s{}]+', s[i:])
        if not m_key:
            return None
        bkey = m_key.group(0)
        i += len(bkey)
        while i < n and s[i].isspace():
            i += 1
        if i >= n or s[i] != '{':
            return None
        bstart = i + 1
        depth = 1
        j = bstart
        in_q = False
        while j < n and depth > 0:
            ch = s[j]
            if ch == "'":
                if j + 1 < n and s[j + 1] == "'":
                    j += 2; continue
                elif not in_q and j + 1 < n and s[j + 1] in '{}#<>':
                    in_q = True
                elif in_q:
                    in_q = False
            elif not in_q:
                if ch == '{': depth += 1
                elif ch == '}': depth -= 1
            j += 1
        if depth != 0:
            return None
        branches[bkey] = s[bstart:j - 1]
        i = j
    return None

def _tags_balanced(tag_list):
    stack = []
    for t in tag_list:
        if t.endswith('/>'):
            continue
        if t.startswith('</'):
            name = t[2:-1].strip()
            if not stack or stack[-1] != name:
                return False
            stack.pop()
        else:
            name = t[1:-1].strip()
            stack.append(name)
    return not stack

def _parse_icu_meta(text):
    s = str(text)
    all_vars = set()
    non_plural_vars = set()
    plural_vars = {}
    select_vars = {}
    all_tags = []

    def walk(sub):
        n = len(sub)
        i = 0
        in_q = False
        plain_buf = []
        branch_tags = []
        while i < n:
            ch = sub[i]
            if ch == "'":
                if i + 1 < n and sub[i + 1] == "'":
                    plain_buf.append("'")
                    i += 2; continue
                elif not in_q and i + 1 < n and sub[i + 1] in '{}#<>':
                    in_q = True; i += 1; continue
                elif in_q:
                    in_q = False; i += 1; continue
            if not in_q and ch == '{':
                res = _parse_icu_block(sub, i)
                if res is None:
                    return False
                end_i, info = res
                v, k = info['var'], info['kind']
                all_vars.add(v)
                if k in ('plural', 'selectordinal'):
                    if 'other' not in info['branches']:
                        return False
                    plural_vars.setdefault(v, set()).update(info['branches'].keys())
                    for btext in info['branches'].values():
                        if not walk(btext):
                            return False
                elif k == 'select':
                    if 'other' not in info['branches']:
                        return False
                    non_plural_vars.add(v)
                    select_vars.setdefault(v, set()).update(info['branches'].keys())
                    for btext in info['branches'].values():
                        if not walk(btext):
                            return False
                else:
                    non_plural_vars.add(v)
                i = end_i
                continue
            if not in_q and ch == '}':
                return False
            plain_buf.append(ch)
            i += 1
        joined = ''.join(plain_buf)
        for t in _TAG_RE.findall(joined):
            all_tags.append(t)
            branch_tags.append(t)
        return True

    ok = walk(s)
    return all_vars, non_plural_vars, plural_vars, select_vars, all_tags, ok

def strip_icu(value):
    s = str(value); res = ''; i = 0
    while i < len(s):
        if s[i] == '{':
            depth = 0; j = i
            while j < len(s):
                if s[j] == '{': depth += 1
                elif s[j] == '}':
                    depth -= 1
                    if depth == 0: break
                j += 1
            if j < len(s) and re.match(r'^[A-Za-z_][A-Za-z0-9_.-]*,\s*(plural|selectordinal|select)\s*,', s[i+1:j]):
                res += '{__ICU__}'; i = j + 1; continue
        res += s[i]; i += 1
    return res

def tokens(value):
    c = {}; st = strip_icu(value)
    for t in re.findall(r'<[^>]*>|\{[A-Za-z_][A-Za-z0-9_.-]*\}', st):
        c[t] = c.get(t, 0) + 1
    return c

def struct_ok(en, zh):
    """ICU MessageFormat 结构校验：支持中文复数省略 one 分支或直写 {var}，同时严格校验变量名、select 分支和富文本标签。"""
    en_vars, en_np, en_pl, en_sel, en_tags, en_ok = _parse_icu_meta(en)
    zh_vars, zh_np, zh_pl, zh_sel, zh_tags, zh_ok = _parse_icu_meta(zh)
    if not en_ok:
        a, b = str(en), str(zh)
        return (a.count('{') == b.count('{') and a.count('}') == b.count('}')
                and sorted(re.findall(r'<[^>]*>', a)) == sorted(re.findall(r'<[^>]*>', b)))
    if not zh_ok:
        return False
    if not zh_vars.issubset(en_vars):
        return False
    if not en_np.issubset(zh_vars):
        return False
    if set(zh_sel.keys()) != set(en_sel.keys()):
        return False
    for v, keys in en_sel.items():
        if zh_sel[v] != keys:
            return False
    for v, keys in en_pl.items():
        if v in zh_pl:
            if '=0' in keys and '=0' not in zh_pl[v]:
                return False
            if not zh_pl[v].issubset(keys | {'other', 'one', 'zero', '=0', '=1'}):
                return False
        elif v in zh_vars:
            if '=0' in keys:
                return False
        else:
            if '#' in str(en) or '=0' in keys:
                return False
    if set(zh_tags) != set(en_tags):
        return False
    if _tags_balanced(en_tags) and not _tags_balanced(zh_tags):
        return False
    if not en_pl and not en_sel:
        if sorted(en_tags) != sorted(zh_tags):
            return False
    return True


# ---------- 术语与错别字的机械检查 ----------
# audit-glossary.py（全库审计）与 batch-tool.py（翻译批次自检）共用这一份规则。
# 2026-11-27 术语统一新增：中文省略号只用单个 …、Web search=网页搜索、Review comments=审查评论；
# 2026-11-28：Review 检查扩到 PR/代码审查的固定搭配；
# 2026-11-28 术语统一 D9：直角引号「」、Are you sure 句省略「您」、Reviewer 译「审核人员/评审者」、PR 流程用「评审」、
# limit increase request 译「限额提升请求」、产品名 Code 译「代码」、数字紧贴中文量词；
# 2026-11-28 术语统一 D8：disable 一族译「停用」、句首的 Enable / Enabling / Enabled 与「and enable …」译「开启」。
BAD_TYPOS = ('撤消', '帐单', '帐号', '帐户', '迷您', '您们')
# PR / 代码审查流程里 Review 根词的固定搭配：一律译「审查」，不得用「审阅」（人阅读文档、合同、草稿的 review 不在此列）
REVIEW_RE = re.compile(r'\breview comments?\b|\b(?:code|pr) review\b|\breviewed\b|\breviewers?\b|\b(?:pending|ready for) review\b')
# 英文恰为 Code 但不是产品名的键（文件类型、Artifact 类型、代码块语言、图标与分类名、活动摘要里的小写 code）：
# 这些仍译「代码」；其余（与 Chat、Claude 并列的产品名）应保留 Code。同步新版本后如新增此类键，按调用点判断后加进来
CODE_KIND_KEYS = {('fe', '/GfNmXqa0P'), ('fe', '0Aa0N5O99r'), ('fe', '6DGKcWW2C1'), ('fe', 'G8PgU8iXdR'), ('fe', 'USCMzD6r9q'),
                  ('fe', 'WXQGP2/7Ta'), ('fe', 'xX14rECk4J'), ('fe', 'xwbvXroWpK'), ('fe', 'yje76+c4Gb')}
UNIT_NO_SPACE = re.compile(r'\d[年月日天周号位次个条项名份秒]')
# disable 一族（disable / disabled / disabling）一律译「禁用」，不用「停用」；英文不是这一族而译「停用」的键（Retired、deactivated、turned off、stop 等）不属此列
DISABLE_RE = re.compile(r'\b(?:disable[sd]?|disabling)\b', re.I)


def string_issues(en, zh, layer=None, key=None):
    """一条译文的机械检查 -> [(类别, 规则)]。类别 'typo'：错别字与括号重复词；'glossary'：术语规范。
    enable（功能开关）= 启用 / 已启用。原文的 turn on / is on 仍译「开启」，同一句里两种都会出现，所以只查固定位置：
    句首的 Enable / Enabling 不译「开启」、句首的 Enabled 不含「开启」、「and enable …」不译「并开启」
    （策略说明里原样保留的字面量 “enabled” / “disabled” 不受影响）。"""
    issues = []
    for w in BAD_TYPOS:
        if w in zh:
            issues.append(('typo', w))
    if re.search(r'([\u4e00-\u9fff]{2,4})[（(]\1[）)]', zh):
        issues.append(('typo', '括号重复词'))

    def glossary(rule, hit):
        if hit:
            issues.append(('glossary', rule))

    el = en.lower()
    glossary('Artifact→作品', re.search(r'\bartifacts?\b', el) and '作品' in zh)
    glossary('Remote Control→远程控制', re.search(r'\bremote control\b', el) and '远程控制' in zh)
    glossary('Subagent→中文', re.search(r'\bsub-?agents?\b', el) and ('子智能体' in zh or '子代理' in zh))
    glossary('Agent→智能体', re.search(r'\bagents?\b', el) and '智能体' in zh)
    glossary('Sandbox→沙箱', re.search(r'\bsandbox\w*\b', el) and '沙箱' in zh)
    glossary('PR→拉取请求', re.search(r'\bpull requests?\b', el) and '拉取请求' in zh)
    glossary('Side chat→聊天', re.search(r'\bside chat\b', el) and ('侧边聊天' in zh or '旁支聊天' in zh))
    glossary('Thread→线程', re.search(r'\bthreads?\b', el) and '线程' in zh)
    glossary('Telemetry→诊断', re.search(r'\btelemetry\b', el) and '诊断' in zh)
    glossary('Account→账号', re.search(r'\baccount\b', el) and '账号' in zh)
    glossary('Computer use→电脑操作', re.search(r'\bcomputer use\b', el) and '电脑操作' in zh)
    glossary('Output style→输出样式', re.search(r'\boutput styles?\b', el) and '输出样式' in zh)
    glossary('Effort→非思考强度', re.search(r'\befforts?\b', el) and any(w in zh for w in ('思考深度', '推理强度', '投入度')))
    glossary('Prompt→提示(缺词)', re.search(r'\bprompt[- ]cache\b|\bsystem prompt\b|\bprompt injection\b', el)
             and re.search(r'提示(?!词)', zh))
    glossary('LLM Token→令牌/词元', re.search(r'\b(input|output|cached|max|prompt-cache)\s+tokens?\b|\btoken\s+limits?\b', el)
             and ('令牌' in zh or '词元' in zh))
    glossary('省略号→单个 …（禁 ... 与 ……）', re.search(r'[\u4e00-\u9fff]', zh) and ('...' in zh or '……' in zh))
    glossary('Web search→网络搜索', re.search(r'\bweb search', el) and '网络搜索' in zh)
    glossary('Review（PR/代码审查流程）→审查，不用审阅', REVIEW_RE.search(el) and '审阅' in zh)
    glossary('引号→使用 “ ”（不用直角引号「」）', '「' in zh or '」' in zh)
    glossary('Are you sure…→您确定要（不省略您）', re.search(r'\bare you sure\b', el) and re.match(r'^(确定要|确实要)', zh))
    glossary('Reviewer→审查者/审核者（不用审核人员、评审者）', re.search(r'\breviewers?\b', el)
             and ('审核人员' in zh or '评审者' in zh))
    glossary('Review（PR/代码审查流程）→审查，不用评审', REVIEW_RE.search(el) and not re.search(r'peer review', el) and '评审' in zh)
    glossary('Limit increase request→提高限额请求', re.search(r'limit increase requests?', el) and '限额提升请求' in zh)
    glossary('Code（产品名）→保留英文', el == 'code' and '代码' in zh and (layer, key) not in CODE_KIND_KEYS)
    glossary('数字与中文量词之间留空格（6 个月、365 天）', bool(UNIT_NO_SPACE.search(zh)))
    glossary('Disable 一族→禁用（不用停用）', bool(DISABLE_RE.search(el)) and '停用' in zh)
    glossary('Enable（功能开关）→启用，不用开启', bool(re.match(r'(?:enable|enabling)\b', el)) and zh.startswith('开启'))
    glossary('Enable（功能开关）→启用，不用开启', bool(re.search(r'\band enable\b', el)) and '并开启' in zh)
    glossary('Enable（功能开关）→启用，不用开启', bool(re.match(r'enabled\b', el)) and '开启' in zh)
    return issues
