# Claude-Desktop-Portable

## 便携安装

正在测试

## 中文汉化

当前只适配Linux端，相关源代码在`zh-i18n/`

使用方法：

1. `git clone https://github.com/zhongruan0522/Claude-Desktop-Portable`
2. `cd zh-i18n`
3. `sudo ./install-linux.sh `

更多请看[linux-readme](zh-i18n/linux-readme.md),注意此文件由AI编写

## Code Mode 补丁

Claude Code 的 API 请求走第三方网关或代理时，Code Mode 默认不开放。`code_mode/` 里的工具给本机的 Claude Code 打补丁，
让终端里的 `claude` 和 Claude Desktop 经 SSH 开的会话都能进入 Code Mode（Linux）。

使用方法：

1. `cd code_mode`
2. `./install-codemode.sh`

更多请看[code_mode/README](code_mode/README.md)
