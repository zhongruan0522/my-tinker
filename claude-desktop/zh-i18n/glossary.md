# Claude Desktop Linux 汉化术语与校对规范

> 本规范适用于本仓库维护的 Linux 全量六层词典（`language/zh-CN/linux/{dictionary,overrides,desktop-shell-dictionary,frame-shell-dictionary,artifact-type-dictionary}.json`、`language/zh-CN/dynamic/zh-CN.json`）以及 JS 硬编码规则（`hardcoded.json`、`frontend-hardcoded.json`、`assets-manifest.json`）。后续版本增量同步与校对请统一以本文档与 `zh-i18n/work/audit-glossary.py` 为准。

---

## 一、最高原则：官方优先、直接复用

1. **官方桌面壳 `zh-Hans.json` 全量原样复用**：
   - `app.asar:/resources/i18n/zh-Hans.json` 提供的全部官方简体中文条目直接原样并入桌面壳词典（零改动，含官方人称「您」、官方保留英文专名及官方中文复数简化写法）。
   - `install-linux.py` 与 `zh-i18n/work/common5x.py` 的 `struct_ok()` 已升级为完整 ICU MessageFormat 校验器，兼容中文省略 `one` 分支或直写 `{var}` 的合法复数写法。
2. **跨层同原文复用**：前端、`frame-shell`、`dynamic` 中与官方 `zh-Hans.json` 英文原文完全一致且无语境歧义的条目，直接复用官方译文。
3. **全库人称对齐官方**：
   - 界面/系统面向用户的全部文案统一使用官方人称 **`您`**（不再把官方「您」改为「你」）。
   - **唯一例外**：用户发给 Claude 的第一人称示例提示词（如 `I want... First ask me to point you at...` / `Hey Claude, could you...`，其中 `you` 指代 Claude 本人）保留 **`你`**。
   - 严禁误改词中字（如「迷你」不可误作「迷您」），严禁使用「您们」。

---

## 二、官方既定术语（全库对齐 `zh-Hans.json`）

| 英文原文 | 规范译法 | 语境区分与禁用词 |
| :--- | :--- | :--- |
| `Artifact` / `Artifacts` | 保留 **`Artifact`** / **`Artifacts`**（`live artifact`=「实时 Artifact」） | 禁用「作品」「制品」「工件」「产物」；`your work`、`motion pieces` 等普通英语的 work / piece 不在此列 |
| `Skill` / `Skills` | 保留 **`Skill`** / **`Skills`** | 仅指 Claude Skill 功能/对象；人类通用技能（如招聘要求、熟练度）仍译「技能」 |
| `Remote Control` | 保留 **`Remote Control`** | 禁用「远程控制」 |
| `Computer access`（功能名，`Claude computer access` 同） | **`计算机访问`** | 禁用「电脑访问」「电脑访问权限」；与 `Computer use`=「计算机使用」同一口径 |
| `Claude`（桌面应用里与 `Code` 并列的统一体验） | 保留 **`Claude`** | 19.28495.1 把原来分开的 `Chat` 与 `Cowork` 体验合并为统一的 `Claude`：`Claude and Code`=「Claude 和 Code」、`the Claude tab`=「Claude 标签页」、`Claude sessions`=「Claude 会话」、`Claude files`=「Claude 文件」、`Claude settings`=「Claude 设置」、`Claude’s workspace`=「Claude 的工作区」、`Claude computer access`=「Claude 计算机访问」、`Claude in the cloud`=「云端 Claude」、`cloud tasks`=「云端任务」；`Unified Claude` 保留原名，`unified Claude experience`=「统一的 Claude 体验」。原 `Cowork tasks` 在前端一律改写为 `tasks`，译「任务」。仍然单独出现的产品 `Chat`（`Chat mode`、与 Claude Code 并列的 `Chat`）照旧译「对话」 |
| `Cowork` / `Claude Code` / `Code tab` / `Claude Design` / `Claude Tag` / `Claude Science` / `Claude Duet` / `Office Agents` | 保留专名（`Code 标签页`、`Code 会话`） | 保持原名不译，复数形式照抄（`Office Agents`）。前端自 19.28495.1 起不再有 `Cowork` 产品名；桌面壳（`app.asar` 主进程）的提示仍以 `Cowork` 称呼本地工作区（`Cowork requires QEMU`、`Delete Cowork data and restart`），保持原名。与 `Claude` 并列的 `Code`（标签页名、筛选项、来源名）以及 `Enable Code`、`Allow Code`、`Claude and Code` 一律保留 **`Code`**；文件类型、Artifact 类型、代码块语言的 `Code` 仍译「代码」 |
| `Token` | LLM 计量保留 **`Token`**；认证/凭据用 **`令牌`** | 严禁把 LLM 输入/输出/缓存 Token 译作「令牌」「词元」或小写 `token` |
| `Prompt` | LLM 语境用 **`提示词`**；UI 弹窗/询问用 **`提示`** | `System prompt`=系统提示词、`Prompt cache`=提示词缓存、`Prompt injection`=提示词注入 |
| `Hook` / `Hooks` | **`钩子`** | 如「工作树钩子」「模型切换钩子」；文章开场白 hook 除外 |
| `Worktree` | **`工作树`** | 命令行如 `git worktree list`、`skip-worktree` 保持原样 |
| `Effort` | **`思考强度`** | 禁用「思考深度」「推理强度」「投入度」「力度档位」 |
| `Plan`（订阅计费） | **`套餐`** | 禁用「计划」「方案」，与 Agent 计划模式彻底区分 |
| `Sandbox` | **`沙盒`** | 禁用「沙箱」 |
| `Computer use` | **`计算机使用`** | 禁用「电脑操作」 |
| `Quick Entry` | **`快速输入`** | — |
| `Chat` / `Conversation` / `Side Chat` / `Session` | `Chat`/`Conversation`=**`对话`**、`Side Chat`=**`侧边对话`**、`Session`=**`会话`** | 禁用「旁支聊天」「侧边聊天」；除指第三方聊天软件外统一以「对话」替代「聊天」 |
| `Transcript` | **`对话记录`** | 禁用「转录」「会话记录」；真实语音转写保留「转写文本」，会议记录保留「会议记录」 |
| `Memory` | AI 记忆=**`记忆`**；RAM 内存=**`内存`** | 严格按语境区分 |
| `Scheduled task` / `Routine` | **`定时任务`** | 禁用「例行程序」「计划任务」；普通英语 routine 保持「常规/日常」 |
| `Auto mode` / `Bypass permissions` | **`自动模式`** / **`绕过权限`** | — |
| `Connector` / `Plugin` / `Extension` | **`连接器`** / **`插件`** / **`扩展程序`**（紧凑短语可用 **`扩展`**） | — |
| `Account` | **`账户`** | 禁用「账号」「帐号」「帐户」；`account executive` 保持「客户经理」 |
| `Dictation` | **`听写`** | 禁用「语音输入」 |
| `Repository` / `Workspace` / `Marketplace` / `Directory` | **`仓库`** / **`工作区`** / **`市场`** / **`目录`** | — |
| `SSH agent` / `Git origin` | **`SSH 代理`** / **`origin`**（或 **`Git 源`**） | Web/iframe `origin` 译「来源」 |
| `Pin` / `Unpin` | 列表/文件夹/对话=**`置顶`/`取消置顶`**；Git origin=**`锁定`/`重新锁定`**；任务栏=**`固定`/`取消固定`** | 按语境区分 |
| `Dismiss` / `Share` / `Blocked`（安全拦截） | **`关闭`** / 协作权限 **`共享`**、外发 **`分享`** / **`已阻止`** | `Dismiss` 的义项例外：PR 审查、Anthropic 的提议/建议被否定用 **`驳回`**，从会话 PR 栏移除用 **`移除`**；「拒绝」留给 `Decline`，「忽略」留给 `Ignore` |

---

## 三、项目选定 Agent / Coding / 产品术语（官方未覆盖项）

| 英文原文 | 规范译法 | 语境区分与禁用词 |
| :--- | :--- | :--- |
| `Agent` / `Subagent` / `Agentic` | 保留 **`Agent`** / **`Subagent`** / **`Agentic`** | 禁用「智能体」「代理」「子智能体」「子代理」（SSH agent 保持「SSH 代理」） |
| `Plan mode` / `Plan`（Agent 规划） | **`计划模式`** / **`计划`** | 与订阅「套餐」彻底隔离 |
| `Blocked`（Agent 任务/会话状态） | **`受阻`** / **`已受阻`** | 与安全策略拦截「已阻止」彻底区分 |
| `Steer` | **`引导`** | 如「引导会话…」「跟进并引导」 |
| `Accept edits` | **`自动接受编辑`** | 禁用单独「接受编辑」 |
| `Rewind` | **`回退`** | 禁用「快退」 |
| `Extended thinking` / `Adaptive thinking` | **`扩展思考`** / **`自适应思考`** | 禁用「深入思考」指代 Extended thinking |
| `MCP App` / `MCP Apps` | 保留 **`MCP App`** / **`MCP Apps`** | 禁用「MCP 应用」 |
| `Pull Request` / `PR` | **`PR`** | 禁用「拉取请求」及小写 `pull request` |
| `Diff` | 保留 **`Diff`** | 仅指代码差异；普通英语 difference 保持「差异/区别」 |
| `Stash`（Git 储藏） | **`暂存`** | 如「暂存更改」「暂存列表」「已暂存」 |
| `Staged`（Git index 待提交） | **`待提交`** / **`待提交区`** | 与 `Stash = 暂存` 严格区分，避免同句撞词 |
| `Fork`（会话分叉） | 保留 **`Fork`** | 禁用「分叉」「复刻」「派生」 |
| `Dispatch` | 功能名保留 **`Dispatch`**，动词译 **`派发`** | 禁用「调度」「发送」「《Dispatch》」 |
| `Thread`（消息/讨论串） | **`讨论串`**（评论作 **`评论串`**） | 严禁译作「线程」 |
| `Findings` | **`发现项`** | 禁用「调查结果」指代代码/安全扫描发现 |
| `Telemetry` | **`遥测`** | 禁用「诊断数据」 |
| `Duplicate`（操作动词） | **`创建副本`** | 与 `Copy = 复制` 彻底区分；名词 duplicates 仍译「重复项」 |
| `Output style` | **`输出风格`** | 禁用「输出样式」 |
| `Monitor`（后台事件监控功能） | **`监控器`**（动词 **`监控`**） | 硬件显示器仍译「显示器」 |
| `Ready for review` | **`待审查`** | 禁用「可审查」「可供审阅」 |
| `Web search` / `Web fetch` | **`网页搜索`** / **`网页抓取`** | 禁用「网络搜索」「网络搜索/获取」；`web search/fetch` 写「网页搜索/抓取」 |
| `Instructions`（给 Claude 的指令内容） | **`指令`** | 功能名 `Instructions for Claude` = **`给 Claude 的指令`**；面向人的设置、转账、组装、分步说明仍译「说明」 |
| `Review`（PR / 代码审查流程） | **`审查`** | `Review comments` = **`审查评论`**，`Review instructions` = **`审查指令`**；该语境不用「回顾」「审阅」「评审」。`Reviewer` / `Reviewers` 按流程分开：PR 页（审查评论的作者、PR 详情的审查者一栏）= **`审查者`**；上架、连接器、发布请求的审核 = **`审核者`**（`审核者反馈`、`告知审核者原因`），不用「审核人员」「评审者」。提交给管理员的上架、发布、权限审核用 **`审核`**（`待审核`、`提交审核`、`返回审核`；发布请求页待处理时的 `Review request` = **`审核请求`**）。人阅读并评判文档、合同、草稿仍译「审阅」；预设模板标题里 Claude 阅读用户贴来的文档类材料（推介、文案、草稿、设计规格、研究设计、协议）并给反馈，同样译 **`审阅`**（审阅我的设计规格），代码、Diff、数据结构仍译 **`审查`**（审查我的 PR Diff） |
| `Critique`（设计点评类预设模板标题） | **`评价`** | 评价界面、评价我的设计、评价我的原型；名词 design critique、peer review 仍作「设计评审」「同行评审」 |
| `Are you sure you want to …?` | **`您确定要…吗？`** | 不省略「您」，不用「确定要…吗？」「确实要…吗？」 |
| 引号（界面文案里引用按钮、页面、设置项、名称） | **`“ ”`**（U+201C / U+201D） | 不用直角引号「」；英文原文用单引号 ‘…’ 的界面名称同样译作 “…”；引号里再套引号时内层用 ‘ ’；字面字符示例（‘.’、‘-’）保持原样 |
| `Limit increase request` | **`提高限额请求`** | 禁用「限额提升请求」；动词仍作「申请提高限额」 |
| `notes` | 记忆建议卡片与未保存的笔记 = **`笔记`**；附加在条目上的备注字段（分诊备注、审核者备注、给管理员的备注、您给 Claude 的备注）= **`备注`** | — |
| `Disable` / `Disabled` / `Disabling`（功能开关） | **`禁用`** / **`已禁用`** | 不用「停用」；与 `Enable` = **`启用`**、`Enabled` = **`已启用`**、`Re-enable` = **`重新启用`** 成对。英文不是 disable 一族的「停用」照旧（`Retired`、`deactivated`、`turned off`、`stop`）。`enable` 指打开某项功能时一律 **`启用`**（启用 HIPAA、启用自动同步），不用「开启」；原文是 `turn on` / `is on` 的仍译「开启」，同一句里两者并存时各译各的（请让管理员开启其中一个）。官方桌面壳 zh-Hans 自己的 3 处「停用」原样复用，不改 |
| `Listed` / `Unlisted`（市场可见性） | **`已上架`** / **`未上架`** | `ls` 工具的 `Listed files` 仍译「列出了文件」 |
| `Billing cycle` / `Billing period` / `Billing date` | **`计费周期`** / **`计费周期`** / **`账单日`** | 禁用「结算周期」「账期」「账单周期」「计费日期」「账单日期」 |
| `Loaded compensation` / `fully-loaded` | **`全成本薪酬`** | 禁用「综合薪酬成本」 |

---

## 四、通用校对红线

1. **零错别字**：统一使用「撤销」（禁「撤消」）、「账单」（禁「帐单」）、「账户」（禁「账号」「帐号」「帐户」）。
2. **避免常见机翻陷阱**：Canvas LMS（教育平台）保持 `Canvas` 不译「画布」；`background` 后台任务不译「背景」；`active` 生效中不译「主动」；macOS `Option` 键不译「选项」；`egress` 统一「出站」不译「出口」；`brief` 简报不译「简介」；`top` 热门/常用不译「顶级」。
3. **排版与 ICU 安全**：中英文与数字间保留单空格（标点紧邻处不加空格），数字与中文量词之间也留空格（6 个月、365 天、1 年、2 月 7 日）；全角中文标点一致；严格通过 `common5x.struct_ok()` 校验。
4. **省略号**：中文一律用单个 `…`（U+2026），不写 ASCII `...`，也不用双 `……`；被截断的标识符前缀与字面示例内容（如 `GOCSPX-...`、证书样例、`glpat-...`）保持原样；JS 文字规则（`frontend-hardcoded.json`）的中文侧同样适用。

---

## 五、Design / Slides 编辑器（Artifact 编辑器层，`linux/artifact-type-dictionary.json`）

这一层是 `app.asar` 内两种 Artifact 编辑器的界面文案：**Design**（设计画布：画板、元素、图层，导出 PNG / SVG / PDF）与
**Slides**（演示文稿编辑器：幻灯片、章节、演讲者备注、放映）。英文原文是脚本里的 `{id, defaultMessage}`，官方随包带 10 种语言、没有中文；
两种编辑器共用的句子是同一个 id，译法必须一致。前四节的所有规范照常适用，下面是这一层的固定译法：

| 英文 | 译法 | 说明 |
| --- | --- | --- |
| `Artboard` | **`画板`** | 禁「艺术板」「画板框架」 |
| `Canvas` | **`画布`** | 这里是设计画布（第四节第 2 条说的是 Canvas LMS，不冲突） |
| `Page` | **`页面`** | 编辑器里与画板并列的导出单位 |
| `Element`（Design） | **`元素`** | |
| `Object`（Slides） | **`对象`** | 幻灯片上的一件内容（文本、图片、表格、视频等） |
| `Piece` | **`元素组`** | 画布上不在任何画板里的一组元素 |
| `Loose piece` | **`散件`** | 强调「不属于任何画板」时用 |
| `Layer` / `Layers` | **`图层`** | |
| `Frame`（Design：画板、图片的边框） | **`边框`** | `runs past its frame` 译「超出边框」 |
| `Frame`（Slides：幻灯片上的内容框） | **`内容框`** | `Video frame` 译「视频帧」 |
| `Slide` | **`幻灯片`** | |
| `Deck` / `Presentation` / `Slide deck` | **`演示文稿`** | |
| `Section`（Slides） | **`章节`** | `Section {n}` 译「章节 {n}」；`SECTION 01` 译「章节 01」 |
| `Speaker notes` | **`演讲者备注`** | 单独出现的 `Notes`（Slides 里）译「备注」 |
| `Present`（动词）/ `Present mode` | **`放映`** / **`放映模式`** | |
| `Theme` | **`主题`** | |
| `Design system` | **`设计系统`** | |
| `Fit` | **`适应`** | `Fit artboards`「适应画板」、`Fit to content`「适应内容」、`Zoom to fit`「缩放以适应」 |
| `Crop` | **`裁剪`** | |
| `Undo` / `Redo` | **`撤销`** / **`重做`** | `Crop undone.`「已撤销裁剪。」、`Move redone.`「已重做移动。」 |
| `Export` | **`导出`** | `Export again`「再次导出」 |
| `Substitute font` | **`替代字体`** | 原文缺字体时顶替显示的字体 |
| `Cover image` | **`封面图`** | |
| `Link card` | **`链接卡片`** | |
| `Shortcut`（键盘） | **`快捷键`** | |
| `Ask Claude` | **`让 Claude …`** | 与现有译法一致（`Ask Claude to fix`「让 Claude 修复」）；按句子通顺可作「请 Claude …」，同一句内不混用 |
| `Alt text` | **`替代文本`** | |
| `Reload` | **`重新加载`** | 禁「刷新」（`refresh` 才是刷新） |
| `Artifacts`、`Claude`、`Token`、`Skill` 等专名 | 按第二节 | |

这一层的文案特点：按钮、菜单项、工具提示要短；给读屏软件用的状态播报（`Crop undone.`、`{dir, select, undo {…} other {…}}`、
`Nothing moved.`、`Copied.`）是完整的短句，英文带句号中文也带句号；`Couldn’t …`、`Try again.` 一类沿用前端的既有译法
（「无法…」「请重试。」）。`{dir, select, undo {…} other {…}}` 两个分支都要译（撤销 / 重做）。
