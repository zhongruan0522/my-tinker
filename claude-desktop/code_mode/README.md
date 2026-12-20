# Code Mode 补丁（Linux）

适用于这样的组合：Claude Code 走第三方 API（网关或代理，`ANTHROPIC_BASE_URL` 不是 Anthropic 自己的地址），同时用 Claude Desktop 经 SSH 连到这台机器。
`1.md` 是 Windows 版手册；本目录是它在 Linux 上的对应实现，外加 Claude Desktop 远程副本需要的补丁。

## 先说结论

**1. Code Mode 对第三方 API 确实是关的。**
Claude Code 启动时有一轮审查，只要请求不是直连 Anthropic API，就以“provider”为由拒绝，提示
`it isn't offered yet through a gateway or proxy`。

**2. 两个都要打，而且不是同一个补丁。**

| 文件 | 谁在用 | 需要的档位 |
|---|---|---|
| npm 安装的 `claude`（`/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe`，`claude` 命令启动的就是它） | 您在终端里直接敲 `claude` | `provider`，等同 Windows 手册的补丁 |
| `~/.claude/remote/ccd-cli/2.1.347-3ad450fa28ff`（Claude Desktop 19.28495.1 固定安装的远程 SSH 副本，Bun AOT `BUNAOT01`） | Claude Desktop 经 SSH 开的每一个会话 | `desktop` |
| `~/.claude/remote/ccd-cli/2.1.345-0cb6427fc088`（Claude Desktop 19.9903.1 的远程副本，同为 `BUNAOT01`） | 上一版 Claude Desktop 经 SSH 开的会话 | `desktop` |
| `~/.claude/remote/ccd-cli/2.1.328-add9c2dcaf02`（旧版 Claude Desktop 6.x 远程副本） | 旧版 Claude Desktop 经 SSH 开的会话 | `desktop` |

- Claude Desktop 从不使用主机上 npm 装的那份。每次连接时，SSH 服务端都会确保 `~/.claude/remote/ccd-cli/` 下有它指定的版本，再用流式接口启动，入口名是 `claude-desktop-3p`。
- 副本的目录名是「版本号-Desktop 清单校验和的哈希前缀」，随 Desktop 版本而定：19.28495.1 是 `2.1.347-3ad450fa28ff`，19.9903.1 是 `2.1.345-0cb6427fc088`。以 `codemode_patch.py --targets` 列出的路径为准。
- 2.1.347 这份二进制与 npm 包 `@anthropic-ai/claude-code-linux-x64` 的同版本逐字节相同。npm 当前最新是 2.1.348，是另一个二进制；两者本目录都验证过。
- Desktop 会话在审查里先被“入口规则”拒绝（非交互、入口名不是 `cli`），走不到 provider 那一步。所以只打手册的 provider 补丁，对 Desktop 无效：实测请求里仍是普通工具。2.1.32x 的理由是非交互、入口名不是 `cli`；2.1.33x 与 2.1.34x（`BUNAOT01` 原生 AOT）的无头启动只认 Agent SDK 入口名，且启动后还会复核开关来源与供应商谓词（见“工作原理”）。
- Desktop 自身没有 Code Mode 的开关，也不会替您设置。

**3. Desktop 会话里 Code Mode 生效，还要满足四个条件。** 补丁不替代它们。

- **开关**写在 `~/.claude/settings.json` 的 `env` 里：`"CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": "1"`。Desktop 会话不继承您终端的环境变量，所以 `codemode_switch.py --on` 这一步不能省。
- **同意标记**在 `~/.claude.json` 里（`codeModeCaveatsAcceptedV1`、`codeModeAutoModeCaveatAcceptedV1`）：2.1.32x / 2.1.33x 需在终端启动一次打过补丁的 `claude` 并回答 Code Mode 对话框；2.1.34x（`BUNAOT01`，实测 2.1.345、2.1.347、2.1.348）的远程 SSH 无头会话不强制要求终端同意标记（仅需 `settings.json` 开关和达标模型）。
- **模型名满足规则**：Fable、Mythos 系列至少 5.2，其他系列至少 5.5。`claude-fable-5-1` 和 `claude-fable-5`（Fable 5）都不行，会被以“model”为由拒绝；Opus 5.5、Sonnet 5.5、Haiku 5.5、Fable 5.2 可以。规则看的是会话启动时的模型名：Desktop 继续一个对话时，把那个对话原来的模型写进启动参数。
- **必须是新开的对话。** 已经存在、而且不是在 Code Mode 里开始的对话，继续它时仍用普通工具。这是 Claude Code 自己的规则，调试日志原文是 `resume: Code Mode is on, but this session isn't using it, so it continues with the ordinary tools. New sessions use Code Mode.` 在对话里事后用 `/model` 换模型也没有用，因为这项审查只在进程启动时做一次。

## 用法

### 一键脚本

```bash
cd claude-desktop/code_mode
./install-codemode.sh                              # 打补丁、打开开关，并验证 Desktop 式会话能拿到 Code Mode
./install-codemode.sh check                        # 各份 Claude Code 的补丁状态与开关
./install-codemode.sh reset                        # 还原原始二进制并关闭开关
./install-codemode.sh --desktop-only install       # 只处理 Desktop 下载的那几份
```

`install` 依次做四件事，任一步没通过就带着该步的输出以非零码退出：

1. 给 `~/.claude/remote/ccd-cli` 下的每一份 Desktop 副本打 `desktop` 档补丁。这里还没有副本时直接报错：Claude Desktop 连接过一次这台主机后才会下载，连接一次再重跑。
2. 给终端里的 `claude` 打 `provider` 档补丁；本机没有 npm 版就跳过。
3. 把开关写进 `~/.claude/settings.json`。
4. 让一个 Desktop 式会话向本地替身发请求，确认请求里带 `REPL` 工具。请求只做记录，不访问真实 API。

脚本不需要 root：目标二进制当前用户可写时只改 `~/.claude` 下的文件；目标不可写（npm 全局安装常见，属 root）时，`sudo -n` 免密可用就自动提权重跑该步，备份仍写当前用户的 `~/.claude/backup`，sudo 不可用则该步失败并提示改用 `sudo ./install-codemode.sh` 运行。需要 python3，且要与三个 `codemode_*.py` 同处一个目录。
Claude Desktop 换一个 Claude Code 版本、或 npm 更新之后补丁就没了，重跑一次即可。已经在运行的会话继续用旧文件，
所以装完后要在 Claude Desktop 里重新连接这台主机并新开对话。

### 分步做法

```bash
cd claude-desktop
python3 code_mode/codemode_patch.py --targets --profile desktop   # 机器上有哪些 Claude Code，各自的完整状态；只读
python3 code_mode/codemode_patch.py --preflight                   # 只读检查
```

`--targets` 不带 `--profile desktop` 时按 `provider` 档位报状态，打过 `desktop` 档位的 Desktop 副本在那里显示为 `PATCHED (provider)`。

### 1. 终端里的 `claude`（npm 版）

```bash
python3 code_mode/codemode_verify.py control --mock        # 可选。未打补丁时应被拒，原因是网关
python3 code_mode/codemode_patch.py --apply                # 备份、打补丁、启动测试、替换
python3 code_mode/codemode_verify.py positive --mock       # 应显示 Code Mode 已开启
```

`--mock` 让验证脚本把 API 流量发到一个只做记录的本地替身，不向您的网关发任何请求。不带 `--mock` 时走您设置里的 API 路由。

### 2. 开关

```bash
python3 code_mode/codemode_switch.py --on      # 写进 ~/.claude/settings.json 的 env
```

### 3. 同意

在终端里启动一次 `claude`，会出现 Code Mode 对话框（默认选中的是 No，要移到 Yes 再回车），然后它重启进入 Code Mode。这一步把同意标记写进 `~/.claude.json`，终端和 Claude Desktop 共用。要在某个终端会话里临时不用 Code Mode，在启动前设 `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0`。

### 4. Claude Desktop 的远程副本

```bash
python3 code_mode/codemode_patch.py --apply --profile desktop --remote
# 或指定单个副本（路径以 --targets 为准）：
python3 code_mode/codemode_patch.py --apply --profile desktop --file ~/.claude/remote/ccd-cli/2.1.347-3ad450fa28ff
python3 code_mode/codemode_verify.py desktop   # 应显示 REPL 工具已提供
```

`--apply --profile desktop --remote` 会直接作用于 `~/.claude/remote/ccd-cli/` 下的远程副本（即使远端主机未安装本机 npm 版 `claude` 也可直接执行）。
`codemode_verify.py desktop` 不带 `--file` 时，查的是 `~/.claude/remote/ccd-cli` 下版本最新的那份副本，也就是 Desktop 现在会启动的那份。它不会去查 npm 装的那份：Desktop 会话不运行那个文件，对它只打 `provider` 档是正常的，查了也只会得到「未提供 REPL」。要查别的文件就加 `--file`。

然后在 Claude Desktop 里重新连接主机并新开对话。已经在运行的会话继续用旧文件，直到退出。要新开对话，不要继续旧对话：旧对话不会进入 Code Mode，原因见上面的第 3 条。

### 还原

```bash
python3 code_mode/codemode_patch.py --restore                                                # npm 版
python3 code_mode/codemode_patch.py --restore --remote                                       # 远程副本
python3 code_mode/codemode_patch.py --restore --file ~/.claude/remote/ccd-cli/2.1.347-3ad450fa28ff
python3 code_mode/codemode_switch.py --off
```

备份在 `~/.claude/backup/<文件名>.bak-<版本>-codemode`，由 `--apply` 在替换之前创建。
`--restore` 遇到本来就没打过补丁的二进制（没有它的备份、读作原版）时报 "nothing to do"，机器上没有相应的 Claude Code 时也一样；所以还原可以在任何时候重跑。

## 工作原理

Claude Code 是 Bun 打包的单文件可执行程序，里面有一个模块负责 Code Mode 的启用审查：几处检查，各能返回一个拒绝理由。补丁做两件事，文件大小不变：

1. 把这个模块在模块表里的三个“字节码”字段清零，运行时于是改为从内嵌源码编译这一个模块，其余模块不受影响；
2. 修改源码里的若干表达式，让审查不再返回某些拒绝理由。

- **`provider` 档位**（手册的做法）：五处改动，只去掉 provider 相关的拒绝。引擎自检、凭据、模型、功能开关、组织策略、同意对话框和所有无头、入口规则都原样保留。只在交互式终端会话里有效。
- **`desktop` 档位**：在 provider 档位的基础上，再去掉会拒绝 Desktop 会话的规则。Desktop 会话是无头启动（非交互，入口名 `claude-desktop-3p`），开关来自 `~/.claude/settings.json`，不是 `--settings`。

Claude Code 2.1.34x（Claude Desktop 19.28495.1 固定的远程 SSH CLI 2.1.347、npm 2.1.348，以及更早的 2.1.321–2.1.345）是 Bun 原生 AOT（`BUNAOT01`，无内嵌 JS 源码），补丁直接落在 x86-64 机器码上：解析 ELF/AOT 头找到代码段，再按指令形态定位 4 处最小改动，并用它们之间的调用关系互相印证（共 20 字节，文件大小不变，无需清零字节码字段）：

- **`P1` / `P2`（`provider` 档）**：将 Code Mode 模块私有的两个供应商拒绝谓词（自定义网关检测、第三方供应商检测）入口改为直接返回 JS `false`（`mov $6, %eax; ret`），统一覆盖启动审查与异步复核；
- **`D1` / `D2`（`desktop` 档额外两处）**：跳过 `getCodeModeIneligibilityReason` 的无头入口名白名单检查（保留交互式 `cli` 与后续所有检查），以及放行无头启动下来自 `~/.claude/settings.json` 的开关来源检查。

**`desktop` 档位具体改哪里**，取决于模块布局：

| 模块布局 | provider 档位之外再改 | 不用改 |
|---|---|---|
| 2.1.34x `AOT`（Desktop 19.28495.1 安装的 2.1.347、npm 2.1.348，`BUNAOT01`） | `D1` 无头入口白名单；`D2` 无头 `settings.json` 开关来源检查（`P1`/`P2` 已覆盖启动与异步复核） | 模型版本门槛、`--disallowedTools`、组织策略、引擎自检均原样保留 |
| 2.1.33x（Layout A，2.1.332） | 入口规则；无头启动的“开关必须来自 `--settings`”；启动后的复核；它登记的否决回调 | 功能开关，拿不到开关值时它本来就是开的；`CLAUDE_AGENT_SDK_MCP_NO_PREFIX` 规则，Desktop 传的是 `0`，CLI 读作未设置 |
| 2.1.32x（Layout B，2.1.328） | 入口规则；服务端下发的功能开关视为打开，因为走第三方 API 时 Desktop 关闭了开关下发 | — |

两种布局下，同意、引擎自检、凭据、模型和策略检查都保持不变。

2.1.33x 有一处要单独说。它的无头启动本来不看同意标记：SDK 应用用 `--settings` 传了开关就算同意，所以那条规则只认 `--settings`。补丁没有把它直接删掉，而是换成“必须已有同意标记”。直接删的后果实测过：没有同意标记的 Desktop 式启动照样拿到 REPL 工具。

AOT 布局里的定位不依赖固定偏移，各处由指令形态认出，并由它们之间的关系锁定到同一个函数上：

- `D1`：「无头启动」判断之后、跳到终端会话路径的那个条件跳转，其落点不远处是与入口名 `"cli"` 的比较，比较失败时跳去返回理由 `entrypoint`；无头分支内部还必须有跳回续接点的跳转。
- `P1`/`P2`：续接点之后紧接着连续调用的两个谓词，结果各过一次布尔转换，两处拒绝跳向同一个目标，且该目标与 `entrypoint` 那块用同一个助手返回字符串；同一对谓词还要在异步复核的助手里再出现一次。
- `D2`：以「开关来源为 settings.json」调用上面这个函数的那次调用，被调函数必须同时包含 `D1` 和 `P1`/`P2`。

2.1.345 与 2.1.347 之间这几处编译出来的指令形态有差别（例如「无头启动」的答案一个存进寄存器、一个存进栈槽），定位器两种形态都认。

工具的一切定位都按内容匹配，不用固定偏移；遇到不认识的文件就拒绝，什么都不写。
替换文件的方式是“复制、改副本、启动副本、改名换入”，从不原地修改。
输出只含 ASCII，最后一行总是 `RESULT: …`。

## 验证记录（2026-12-16，Desktop 19.28495.1 / CLI 2.1.347 与 npm 2.1.348 AOT）

全部在副本上进行：2.1.347 是 Desktop 19.28495.1 固定下载的那一份（313,025,280 字节，SHA256 `4e4eea994ca6...`），2.1.348 是 npm 当前最新版（314,901,248 字节，SHA256 `4b9d91c439fe...`）。本机实际安装的 Claude Desktop 19.9903.1、两份 2.1.345 和 `~/.claude/settings.json` 没有改动。

| 验证项 | 结果 |
|---|---|
| `--check --profile desktop`：两版原版与已打补丁的副本 | 各唯一命中 4 处 AOT 改动（`P1`/`P2`/`D1`/`D2`），识别为 `layout AOT` |
| `--apply --profile desktop`（备份、真实 `boot_test`、替换）+ 重复 `--apply` | 通过；再次 `--apply` 提示已是目标状态。补丁后 SHA256：2.1.347 `90a935a56eef...`，2.1.348 `9f686b5f4ed2...` |
| `codemode_verify.py desktop`（入口名 `claude-desktop-3p`、`claude-desktop`） | 均通过，请求的工具列表只有 `REPL` |
| 反向对照：开关 `0`、未配置开关、旧模型 `claude-sonnet-4-6`、`--disallowedTools REPL` | 全部退回普通工具集，原有安全门控均保持生效 |
| 全新的用户目录（没有同意标记），开关打开 | 仍提供 `REPL`：`BUNAOT01` 的无头 Desktop 会话不要求终端同意标记 |
| 未打补丁的原版，开关打开 | 普通工具集，没有 `REPL` |
| `provider` 档位（终端，伪终端）：`control` / `positive` / `positive --fresh-consent` / `negative` | 未打补丁被拒，原因是网关；打补丁后 Code Mode 开启；首次启动弹出同意对话框并可回答；开关关闭时没有任何 Code Mode 输出 |
| `--restore` | 还原后 SHA256 与原版逐字节一致 |
| 回归 2.1.345：用新定位器打出的补丁 | SHA256 与此前记录的 `b4382ca7...` 相同，`codemode_verify.py desktop` 通过 |
| `install-codemode.sh` 在临时用户目录里整轮运行 | `check` → `install` → 重复 `install` → `check` → `reset` → `check` 全部符合预期：两份远程副本与一份 npm 版各到目标档位，开关随 `install` 打开、随 `reset` 关闭，还原后三份的 SHA256 与原版一致；`--desktop-only` 只动远程副本；没有 Desktop 副本时直接报错退出 |

**没有验证到的**：真实的 Claude Desktop 19.28495.1 界面。本机装的仍是 19.9903.1，上面关于 2.1.347 的结论来自 Desktop 式启动的会话发出的请求。

## 历史验证记录（2026-12-11，Desktop 19.9903.1 / CLI 2.1.345 AOT）

在 Claude Desktop 19.9903.1 内置远程 SSH CLI `2.1.345`（`BUNAOT01`，303,960,936 字节，SHA256 `ae700e8ead0c...`）副本上完成全链路实测：

| 验证项 | 结果 |
|---|---|
| `--check --profile desktop` / `--preflight --profile desktop` | 零硬编码偏移唯一命中 4 处 AOT 改动（`P1`/`P2`/`D1`/`D2`），识别为 `layout AOT` |
| `--apply --profile desktop`（含备份、真实 `boot_test`、替换）+ 重复 `--apply` 幂等 | 通过；再次 `--apply` 提示已是目标状态 |
| `codemode_verify.py desktop`（`claude-desktop-3p`、`claude-desktop`、无同意标记） | 均通过，请求工具集仅提供 `REPL` |
| 模拟完整工具调用回路（`claude-fable-5-2` / `claude-opus-5-5`，返回 `REPL` 调用 `6 * 7`） | 真实执行 JS 并返回 `42`，会话正常退出（`exit=0`） |
| 反向对照：开关 `0`、未配置开关、旧模型 `claude-sonnet-4-6`、`--disallowedTools REPL` | 全部退回普通工具集，原有安全门控均保持生效 |
| `--restore` 还原 + 还原后再跑 `codemode_verify.py desktop` | 还原后 SHA256 与原版逐字节一致；原版验证如期失败（退回普通工具） |

## 历史验证记录（2026-11-28，Layout A / B）

全部在副本上进行，机器上真实安装的四个文件没有改动过（哈希与原版一致）。原始输出见 `verification-2026-11-28.log`，2.1.33x 的部分在同一文件的后半段。

| 验证项 | 结果 |
|---|---|
| 清零字节码字段后运行时确实执行模块源码（改一个字符串，启动提示随之改变） | 通过 |
| `claude`，未打补丁，伪终端交互启动 | 被拒，原因“不支持网关或代理” |
| `claude`，provider 档位，首次启动 | 同意对话框可回答，横幅显示 Code Mode 已开启 |
| `claude`，provider 档位，开关关闭 | 没有任何 Code Mode 输出 |
| 远程副本，仅 provider 档位，Desktop 式启动 | 无效，仍是普通工具 |
| 远程副本，desktop 档位，Desktop 式启动，开关、同意、模型都满足 | 请求的工具列表只有 `REPL` |
| 同上，但没有同意标记、或开关关闭、或模型是 `claude-fable-5-1` | 退回普通工具 |
| 同上，按 Desktop 的宿主凭据通道启动 | 结果相同 |
| 打补丁、重复打补丁、还原、再打补丁 | 通过，还原后哈希与原版一致 |
| npm 2.1.332 副本，desktop 档位，Desktop 式启动，开关、同意、模型都满足 | 请求的工具列表只有 `REPL`；替身回一次 REPL 调用，脚本真的执行了 |
| 同上，没有同意标记、开关关闭、模型是 `claude-fable-5-1` | 各自退回普通工具 |
| 同上，逐个叠加编辑项 | 依次被拒：入口规则、`not_passed`、`headless_provider`；缺否决回调时 REPL 调用被拦下（“Nothing ran.”） |
| 同上，`CLAUDE_AGENT_SDK_MCP_NO_PREFIX` 设为 `1` | 被拒，这条规则没有放宽；Desktop 实际传的 `0` 不触发 |
| 同上，无头规则被直接删掉的对照副本，没有同意标记 | 拿到了 `REPL` 工具，所以工具不这么做 |
| `codemode_verify.py desktop`，npm 2.1.332 副本 | 通过；对未打补丁的原版失败 |
| 已打补丁的 2.1.328 副本，按 Desktop 的真实启动参数回放（工具黑白名单、托管设置、权限模式、插件目录），新会话，模型为 Fable 5.2、Opus 5.5 或 Sonnet 5.5 | 工具列表只有 `REPL` 和 `Poll` |
| 同上，模型为 Fable 5.1 或 Fable 5，或者继续一个不在 Code Mode 里的旧对话 | 普通工具 |

### 没有验证到的

- **真实的 Claude Desktop 界面**。这里只能证明 Desktop 式启动的会话发出的第一个请求带 REPL 工具。REPL 的结果在界面里如何显示、权限提示如何弹出、与 Desktop 自带的 MCP 工具如何配合，都未知。
- **`task` 模式**，即让模型真的通过 REPL 工具干活。它需要真实 API，留给您跑：`python3 code_mode/codemode_verify.py task`。不带 `--mock`，会向您设置里的 API 路由发一个小请求。
- **真实的 Claude Desktop 配 2.1.33x**。这台机器上现在没有这个组合，Desktop 6.28899.6 固定安装 2.1.328。2.1.33x 的结论都来自 npm 版的副本，配上从真实 Desktop 会话里抓取的环境（去掉敏感项）来模拟 Desktop 式启动。

## 已知限制

- **更新会冲掉补丁。** npm 更新会换掉 `claude.exe`；Claude Desktop 换一个 CLI 版本会下载新文件。之后重新运行 `./install-codemode.sh`。
- **`desktop` 档位认三种模块布局**：2.1.34x（`BUNAOT01` AOT，已验证 2.1.345、2.1.347、2.1.348）、2.1.33x（Layout A，2.1.332）和 2.1.32x（Layout B，2.1.321–2.1.328）。每一种都按内容与结构匹配；不认识的构建会直接拒绝，不写盘。CLI 换版本以后重跑 `./install-codemode.sh` 即可：它先打补丁再验证，哪一步不认都会停下来并打印原因。
- **`desktop` 档位放宽了入口规则**，这份副本用 `claude -p` 启动时也会进入 Code Mode。2.1.33x 的副本还要求 `~/.claude.json` 里已有同意标记，否则退回普通工具，理由文字沿用“开关要在 `--settings` 里”那一条。流式输出里没有这条警告，Desktop 界面里会怎样显示没有验证。
- **Code Mode 开启时**，Remote Control、Claude in Chrome 和 computer use 不可用；这样开启的会话只能在 Code Mode 开启的情况下恢复，云端会话和 Claude 的手机、网页应用无法接续。以上是对话框原文的要点，同意前请自己读一遍。
- **Desktop 会话带有 `CLAUDE_AGENT_SDK_MCP_NO_PREFIX`，值为 `0`。** 2.1.328 没有针对它的规则。2.1.332 在无头模式下有一条规则：这个变量被设置就拒绝，理由是应用自己的工具可能占用脚本所用函数的名字。CLI 把 `0` 读作未设置，所以 Desktop 会话不触发它，实测设为 `1` 才会被拒；补丁没有动这条规则。MCP 工具在 REPL 里如何命名、是否冲突，仍然没有验证。
- **验证脚本的早期版本有一次失误**：把一个假令牌发到了 Anthropic 的令牌校验地址，收到 401。假令牌不含任何真实信息。现在的版本把 API 地址从一开始就放进进程环境，所有请求只到本地替身。

## 与 Windows 手册的对应

- `provider` 档位就是手册的五处源码改动加头部清零，Linux 上模块内容相同。
- Linux 版的模块名前缀是 `/$bunfs/root/`，Windows 是 `B:/~BUN/root/`，两种工具都认。
- Linux 上 npm 包的可执行文件也叫 `claude.exe`，与 `@anthropic-ai/claude-code-linux-x64/claude` 是硬链接，所以同样采用“复制后改名”来替换。
- 手册第 7 步的交互验证改用 Linux 伪终端实现。对话框高亮的画法与 Windows 不同，脚本按实际输出做了适配。
