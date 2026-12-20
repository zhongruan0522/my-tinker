#!/usr/bin/env bash
# ============================================================================
#  Claude Code Mode 一键脚本（Linux）
#
#  Claude Code 的 API 请求走网关或代理（非 Anthropic 官方地址）时，Code Mode
#  默认不开放。本脚本给本机的 Claude Code 打补丁，让新开的会话能进入 Code Mode：
#    - Claude Desktop 经 SSH 连到本机开的会话：用 Desktop 下载到
#      ~/.claude/remote/ccd-cli 的那份 Claude Code（desktop 档）
#    - 终端里的 claude：npm 安装的那一份（provider 档）
#  原始二进制备份在 ~/.claude/backup。补丁按内容定位，遇到没见过的构建会拒绝并保持原样。
#
#  用法：
#    ./install-codemode.sh                   # 打补丁、打开开关，并验证 Desktop 式会话能拿到 Code Mode
#    ./install-codemode.sh check             # 查看各份 Claude Code 的补丁状态与开关
#    ./install-codemode.sh reset             # 还原原始二进制并关闭开关
#    ./install-codemode.sh --desktop-only …  # 只处理 Desktop 下载的那几份
#
#  说明：
#    * 不需要 root：目标二进制当前用户可写时，改动只落在 ~/.claude 下；需要 python3。
#    * 目标二进制不可写（npm 全局安装常见，属 root）时：sudo -n 免密可用即自动提权重跑
#      该步，备份仍写当前用户的 ~/.claude/backup；sudo 不可用则该步失败并提示改用 sudo 运行。
#    * 本脚本须与 codemode_patch.py、codemode_switch.py、codemode_verify.py 同处一个目录。
#    * Claude Desktop 换一个 Claude Code 版本后会重新下载，补丁随之丢失；重跑本脚本即可。
#    * 已在运行的会话继续用旧文件。装完后在 Claude Desktop 里重新连接这台主机，并新开对话。
#    * 验证一步让一个 Desktop 式会话向本地替身发请求，不访问真实 API。
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PATCH="${SCRIPT_DIR}/codemode_patch.py"
SWITCH="${SCRIPT_DIR}/codemode_switch.py"
VERIFY="${SCRIPT_DIR}/codemode_verify.py"
REMOTE_DIR="${HOME}/.claude/remote/ccd-cli"
DESKTOP_ONLY=0
COMMAND="install"

while [ $# -gt 0 ]; do
  case "$1" in
    install|reset|check) COMMAND="$1" ;;
    --desktop-only) DESKTOP_ONLY=1 ;;
    -h|--help) sed -n '3,22p' "$0" | sed 's/^# \{1,2\}//' | grep -v '^#$'; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 1 ;;
  esac
  shift
done

fail() { echo "错误: $*" >&2; exit 1; }
step() { echo; echo "== $1 =="; }
bad() { echo "  ✗ 这一步没有通过，见上面的输出"; PROBLEMS=$((PROBLEMS + 1)); }

# 运行一个 Python 工具：输出缩进两格原样显示，全文存入 OUTPUT、最后一行存入 RESULT；
# 工具退出码非 0 时返回 1
run_tool() {
  local out rc
  set +e
  out="$(python3 "$@" 2>&1)"
  rc=$?
  set -e
  printf '%s\n' "$out" | sed 's/^/  /'
  OUTPUT="$out"
  RESULT="${out##*$'\n'}"
  [ "$rc" -eq 0 ]
}

# sudo -n 免密是否可用
sudo_ready() {
  command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1
}

# 以 root 重跑工具命令：HOME/USER/LOGNAME/PATH 原样带入——按同一份 PATH 定位到同一个
# 目标二进制，备份也仍写当前用户的 ~/.claude/backup
run_tool_root() {
  local out rc
  set +e
  out="$(sudo -n env HOME="$HOME" USER="${USER:-$(id -un)}" LOGNAME="${USER:-$(id -un)}" \
      PATH="$PATH" python3 "$@" 2>&1)"
  rc=$?
  set -e
  printf '%s\n' "$out" | sed 's/^/  /'
  OUTPUT="$out"
  RESULT="${out##*$'\n'}"
  [ "$rc" -eq 0 ]
}

# 补丁步骤统一入口：工具因目标不可写被拒（PermissionError）时，sudo -n 免密可用就自动
# 提权重跑该步；sudo 不可用则保持失败并给出手动补救提示
run_patch_tool() {
  local rc=0
  run_tool "$@" || rc=$?
  if [ "$rc" -eq 0 ] || ! grep -q "not writable (PermissionError" <<<"${OUTPUT:-}"; then
    return "$rc"
  fi
  if ! sudo_ready; then
    echo "  · 目标二进制不可写，且 sudo -n 免密不可用：请以 root 运行本脚本（sudo ./install-codemode.sh）后重试"
    return "$rc"
  fi
  echo "  · 目标二进制不可写，已用 sudo -n 提权重跑该步"
  run_tool_root "$@"
}

# ~/.claude/remote/ccd-cli 下有没有 Desktop 下载的 Claude Code
desktop_copies_present() {
  [ -d "$REMOTE_DIR" ] && [ -n "$(find "$REMOTE_DIR" -maxdepth 1 -type f -size +50M -print -quit)" ]
}

[ "$(uname -s)" = "Linux" ] || fail "本脚本只适用于 Linux。"
command -v python3 >/dev/null 2>&1 || fail "未找到 python3，请先安装：sudo apt install python3"
for f in "$PATCH" "$SWITCH" "$VERIFY"; do
  [ -f "$f" ] || fail "未找到 $f。本脚本须与 codemode_patch.py、codemode_switch.py、codemode_verify.py 同处一个目录。"
done
PROBLEMS=0

do_install() {
  local npm_done=1

  step "Desktop 下载的 Claude Code（desktop 档）"
  desktop_copies_present || fail "${REMOTE_DIR} 下还没有 Claude Code。Claude Desktop 连接过一次这台主机后才会下载；连接一次后重跑本脚本。"
  run_patch_tool "$PATCH" --apply --remote --profile desktop || bad

  if [ "$DESKTOP_ONLY" -eq 0 ]; then
    step "终端里的 claude（npm 版，provider 档）"
    if run_patch_tool "$PATCH" --apply; then
      :
    elif printf '%s\n' "$OUTPUT" | grep -q "^REFUSED: claude not found"; then
      echo "  · 本机没有终端版的 claude，跳过"
      npm_done=0
    else
      bad
    fi
  fi

  step "开关：~/.claude/settings.json"
  run_tool "$SWITCH" --on || bad

  if [ "$PROBLEMS" -eq 0 ]; then
    step "验证：Desktop 式会话（请求发往本地替身，不访问真实 API）"
    run_tool "$VERIFY" desktop || bad
  fi
  [ "$PROBLEMS" -eq 0 ] || fail "有 ${PROBLEMS} 步没有通过，见上面标 ✗ 的位置。"

  echo
  echo "完成：新开的会话会进入 Code Mode。"
  echo "  · Claude Desktop：重新连接这台主机后新开对话（已在运行的会话继续用旧文件）。"
  echo "  · 模型：Fable、Mythos 系列至少 5.2，其他系列至少 5.5。"
  [ "$npm_done" -eq 0 ] || echo "  · 终端里的 claude 第一次进入 Code Mode 时会弹一次确认对话框。"
}

do_check() {
  step "各份 Claude Code 的补丁状态"
  run_tool "$PATCH" --targets --profile desktop || fail "没有找到可识别的 Claude Code，见上面的输出。"
  step "开关"
  run_tool "$SWITCH" --status || fail "读不到开关状态，见上面的输出。"
}

do_reset() {
  step "Desktop 下载的 Claude Code"
  run_patch_tool "$PATCH" --restore --remote --profile desktop || bad
  if [ "$DESKTOP_ONLY" -eq 0 ]; then
    step "终端里的 claude（npm 版）"
    run_patch_tool "$PATCH" --restore || bad
  fi
  step "开关"
  run_tool "$SWITCH" --off || bad
  [ "$PROBLEMS" -eq 0 ] || fail "有 ${PROBLEMS} 步没有通过，见上面标 ✗ 的位置。"
  echo
  echo "已还原：Claude Code 回到原始二进制，开关已关闭。"
}

case "$COMMAND" in
  install) do_install ;;
  check) do_check ;;
  reset) do_reset ;;
esac
