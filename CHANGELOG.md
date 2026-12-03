# Changelog

本项目的所有显著变更记录于此文件，格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

### Added

- 根目录 `.github/workflows/ci.yml`：统一 CI，按改动路径分别运行 Cherry Studio（lint / 类型检查 / 测试）与 RikkaHub（Kotlin 格式检查 / 单元测试）检查，纯文档改动不触发。
- 根目录 `.github/workflows/build.yml`：push 触发的统一构建，产出 RikkaHub（Android APK + mapping）与 Cherry Studio（Windows / macOS / Linux 安装包）产物，覆盖发布 `Latest` 预发行版并标记为最新，Release 正文包含构建时间与相对上次构建的提交差异。
- 根目录 `.github/dependabot.yml`：Dependabot 覆盖 GitHub Actions、Cherry Studio（npm）与 RikkaHub（npm + gradle）的依赖更新；带本地补丁的依赖不参与自动版本更新。

### Removed

- 子项目级 `cherry-studio/.github` 与 `rikkahub/.github`（含 README 展示图片与 PR 演示截图资源）。
- `cherry-studio/README.md` 与 `rikkahub/README.md`。
- Cherry Studio 中绑定旧子项目级工作流结构的工作流治理测试（`ciCancellation` / `buildWorkflow` / `validationWorkflow` 三个测试文件及 `changeset-policy` 中读取旧 `ci.yml` 的用例），changeset 策略脚本本身的单元测试保留。
