# AGENTS.md

本文件是仓库级统一入口。子目录中更近的 `AGENTS.md` 会补充或覆盖这里的规则；用户在对话中的明确要求优先级最高。整套体系的编写与维护约定见 `docs/AGENTS.md完全使用指南.md`（本地参考，`docs/` 不入库）。

当前工作区为融合项目，请在涉及到对应任务的时候查阅相关的指导文件：[rikkahub](./rikkahub/AGENTS.md)、[cherry-studio](./cherry-studio/AGENTS.md)

## 基础项目介绍

> 若用户未说明任务归属哪一个板块，请结合下列的介绍和实际阅读代码寻找工作区间，也有概论是双项目均涉及到了

1. rikkahub:一个原生Android LLM 聊天客户端，支持切换不同的供应商进行聊天
2. cherry-studio:Cherry Studio is an AI workstation for Windows, macOS, and Linux. Chat with multiple models, work with agents, build knowledge bases, create images, and automate everyday tasks in one place.
3. claude-desktop:针对ClaudeDesktop的汉化脚本，针对ClaudeDesktop、ClaudeCode第三方供应商启动CodeMode的脚本

## 开发注意事项

### 行为反模式警示：拒绝纠错残留

严厉禁止以下“纠偏后残留历史痕迹与自我辩解”的行为模式：

> 用户让做一盘“番茄炒蛋”，Agent 擅自加了“东坡肉”；被指出后虽然去掉了，但提交/PR 时写着「番茄炒蛋（无东坡肉）」，并在注释中大篇幅解释为什么本道菜不需要加东坡肉。

**交付要求**：任何代码、注释、文档、提交信息及回复，都必须直接呈现对齐后的**干净终态设计**（Clean final-state design），严禁包含任何前序错误、自我辩解或“在此删掉某逻辑”的纠错痕迹。

### 提交规范

使用Conventional Commits（`feat:` / `fix:` / `docs:` …），描述用中文，并需要标注处理的项目。

凡使用了 AI 辅助生成或修改的代码，必须在 **commit 信息结尾**（以及对应 **PR 描述**中）按以下格式注明所使用的工具环境和模型：

```
assisted-by：{agent_name}：{model}
```

- `{agent_name}`：使用的 AI 编码工具/环境，如 `opencode`、`codex`、`cursor`
- `{model}`：实际使用的模型（含供应商，格式可参考 `供应商/模型`），如 `Zhipu/GLM-5.3[Max]`

示例：

```bash
git commit -m "feat(channel)[rikkahub]: support batch model pulling

assisted-by：opencode：Zhipu/GLM-5.3[Max]"
```

多个模型/工具参与时逐行列出。纯人工改动无需此声明，但需在 PR 描述中说明。
