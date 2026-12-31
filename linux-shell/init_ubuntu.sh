#!/bin/bash
# =============================================================================
# init_ubuntu.sh — VPS 一键初始化(Ubuntu / Debian)
#
# 适配版本: Ubuntu 26.04 LTS / 24.04 LTS(含 ssh.socket 套接字激活), Debian 12+
#
# 流程: 环境检查 → apt 镜像源(可选国内) → 时间与时区 → 系统更新与极简组件
#       → 用户与 sudo → SSH 加固 → UFW(IPv6 双栈) → Fail2ban
#       → Swap 与 BBR → journal 日志限额 → 自动安全更新
#       → Docker(可选) → 1Panel(可选, 非交互) → 汇总
#
# 关键设计:
#   * Ubuntu >=22.10 的 ssh.socket 套接字激活已兼容: daemon-reload +
#     restart ssh.socket, 未生效则回退传统 ssh.service, 仍失败则回滚配置
#   * UFW 的 SSH 放行端口跟随本脚本配置的 SSH 端口; UFW 已在运行时保留
#     现有规则仅补 SSH 放行; enable 后设人工验证关卡, 验证失败自动
#     ufw disable, 防止锁死
#   * IPv6: 内核支持且未禁用时确保 /etc/default/ufw 的 IPV6=yes(规则
#     双栈生效); 内核不支持则仅配置 IPv4 并明确提示
#   * 国内镜像源切换失败自动回滚默认源; 时间同步国内源用阿里 NTP
#   * Swap 默认 1G(btrfs 跳过自动创建); BBR 仅在内核支持时启用(fq+bbr);
#     进阶 TCP 调优(tcpfit 等)风险高, 不在本脚本内自动执行
#   * 重启 sshd 不影响当前会话(ssh.service 为 KillMode=process), 脚本
#     在本会话内继续执行
#   * 1Panel 通过官方 quick_start.sh 非交互安装, 参数由本脚本代问并校验
#
# 用法(root 直连或 sudo 用户均可):
#   sudo bash init_ubuntu.sh
# =============================================================================
set -u
export DEBIAN_FRONTEND=noninteractive

C_G='\033[0;32m'; C_Y='\033[0;33m'; C_R='\033[0;31m'; C_B='\033[0;34m'; C_N='\033[0m'
msg()  { echo -e "${C_B}== $* ==${C_N}"; }
ok()   { echo -e "${C_G}[OK]${C_N} $*"; }
warn() { echo -e "${C_Y}[提示]${C_N} $*"; }
err()  { echo -e "${C_R}[错误]${C_N} $*" >&2; }
die()  { err "$*"; exit 1; }

# 以 root 权限执行命令(非 root 时自动加 sudo)
srun() {
    if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

apt_install() {
    if [ "$(id -u)" -eq 0 ]; then
        DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
    else
        sudo DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
    fi
}

ask_yn() {  # ask_yn <提示语> <回车默认: y|n>
    local prompt="$1" def="${2:-y}" ans
    while true; do
        read -rp "$prompt" ans
        [ -z "$ans" ] && ans="$def"
        case "$ans" in
            y|Y|yes|YES) return 0 ;;
            n|N|no|NO)   return 1 ;;
            *) warn "请输入 y 或 n" ;;
        esac
    done
}

read_port() {  # read_port <提示语> <回车默认值>, 结果经 stdout 返回
    local prompt="$1" def="$2" p
    while true; do
        read -rp "$prompt" p
        [ -z "$p" ] && p="$def"
        if ! [[ "$p" =~ ^[0-9]+$ ]] || [ "$p" -lt 1 ] || [ "$p" -gt 65535 ]; then
            warn "端口必须是 1-65535 的数字"
            continue
        fi
        echo "$p"
        return 0
    done
}

read_size() {  # read_size <提示语> <回车默认>, 返回如 1G / 512M
    local prompt="$1" def="$2" s
    while true; do
        read -rp "$prompt" s
        [ -z "$s" ] && s="$def"
        [[ "$s" =~ ^[0-9]+([MmGg])$ ]] || { warn "格式: 数字+M 或 G, 如 512M / 1G / 2G"; continue; }
        echo "$s"
        return 0
    done
}

to_mb() {  # "2G"→2048, "512M"→512
    case "$1" in
        *G|*g) echo $((${1%[Gg]} * 1024)) ;;
        *M|*m) echo "${1%[Mm]}" ;;
    esac
}

port_listening() {  # 端口是否有进程监听
    local p="$1"
    if command -v ss >/dev/null 2>&1; then
        ss -H -tlun 2>/dev/null | awk '{print $5}' | grep -Eq "[:.]${p}$"
    elif command -v netstat >/dev/null 2>&1; then
        netstat -tln 2>/dev/null | grep -q ":${p}[[:space:]]"
    else
        return 1
    fi
}

wait_port_listening() {  # 等待端口监听, 最多约 30s
    local p="$1" i
    if ! command -v ss >/dev/null 2>&1 && ! command -v netstat >/dev/null 2>&1; then
        warn "缺少 ss/netstat, 跳过端口监听验证"
        return 0
    fi
    for i in $(seq 1 15); do
        port_listening "$p" && return 0
        sleep 2
    done
    return 1
}

gen_rand() {  # 生成 n 位随机字母数字
    tr -dc 'A-Za-z0-9' </dev/urandom 2>/dev/null | head -c "$1"
    echo
}

# 重启 SSH 服务(自动适配 ssh.socket 套接字激活), 成功返回 0
restart_sshd() {
    local want_port="$1" st en socket_mode=false
    if command -v systemctl >/dev/null 2>&1; then
        st=$(systemctl is-active ssh.socket 2>/dev/null || true)
        en=$(systemctl is-enabled ssh.socket 2>/dev/null || true)
        if [ "$st" = "active" ] || [ "$en" = "enabled" ] || [ "$en" = "enabled-runtime" ]; then
            socket_mode=true
        fi
        if $socket_mode; then
            warn "检测到 ssh.socket 套接字激活(Ubuntu >=22.10), 同步 systemd 配置"
            srun systemctl daemon-reload
            srun systemctl restart ssh.socket
            srun systemctl restart ssh.service 2>/dev/null || true
            if wait_port_listening "$want_port"; then
                return 0
            fi
            warn "套接字方式未生效, 回退为传统 ssh.service 方式"
            srun systemctl disable --now ssh.socket
            srun systemctl enable --now ssh.service
        else
            srun systemctl restart ssh.service 2>/dev/null \
                || srun systemctl restart sshd 2>/dev/null \
                || srun service ssh restart
        fi
    else
        srun service ssh restart 2>/dev/null || srun service sshd restart
    fi
    wait_port_listening "$want_port"
}

# =============================================================================
msg "[0/13] 环境检查"
if [ -r /etc/os-release ]; then
    . /etc/os-release
else
    die "无法读取 /etc/os-release, 无法识别系统"
fi
command -v apt-get >/dev/null 2>&1 || die "仅支持 Debian/Ubuntu 系统(需要 apt-get)"
case "${ID:-unknown}" in
    ubuntu)
        case "${VERSION_ID:-unknown}" in
            26.04|24.04) ok "Ubuntu ${VERSION_ID} LTS(已适配)" ;;
            24.10|25.04|25.10) ok "Ubuntu ${VERSION_ID}(已适配)" ;;
            *) warn "Ubuntu ${VERSION_ID:-unknown} 未列入适配清单, 按通用逻辑继续" ;;
        esac
        ;;
    debian)
        ok "Debian ${VERSION_ID:-unknown}(12+ 已适配)"
        ;;
    *)
        die "仅支持 Ubuntu/Debian, 当前系统: ${PRETTY_NAME:-${NAME:-unknown}}"
        ;;
esac

IPV6_SUPPORTED=false
if [ -f /proc/net/if_inet6 ] && [ "$(sysctl -n net.ipv6.conf.all.disable_ipv6 2>/dev/null)" != "1" ]; then
    IPV6_SUPPORTED=true
    ok "IPv6: 内核支持且未禁用(防火墙将配置双栈规则)"
else
    warn "IPv6: 内核未启用或已禁用(本次仅配置 IPv4 规则)"
fi

# =============================================================================
msg "[1/13] apt 镜像源"
APT_MIRROR_CN=false
if ask_yn "是否切换为国内镜像源(中科大 CERNET, Ubuntu 自动选优)? [y/N]: " n; then
    APT_CODE="${VERSION_CODENAME:-}"
    if [ -z "$APT_CODE" ] && command -v lsb_release >/dev/null 2>&1; then
        APT_CODE=$(lsb_release -cs 2>/dev/null || true)
    fi
    if [ -z "$APT_CODE" ]; then
        warn "无法确定发行版代号, 保持默认源"
    elif [ "$ID" = "ubuntu" ]; then
        MIRROR_ROOT="https://mirrors.cernet.edu.cn/api/apt/mirrorlist/ubuntu"
        MIRROR_SEC="${MIRROR_ROOT}?official_index=1"
        COMPONENTS="main restricted universe multiverse"
        DEB822_FILE="/etc/apt/sources.list.d/ubuntu.sources"
        if [ -f "$DEB822_FILE" ]; then
            srun cp "$DEB822_FILE" "${DEB822_FILE}.bak.initvps"
            srun tee "$DEB822_FILE" >/dev/null <<EOF
Types: deb
URIs: ${MIRROR_ROOT}
Suites: ${APT_CODE} ${APT_CODE}-updates ${APT_CODE}-backports
Components: ${COMPONENTS}
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg

Types: deb
URIs: ${MIRROR_SEC}
Suites: ${APT_CODE}-security
Components: ${COMPONENTS}
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
EOF
        else
            srun cp /etc/apt/sources.list /etc/apt/sources.list.bak.initvps
            srun tee /etc/apt/sources.list >/dev/null <<EOF
deb ${MIRROR_ROOT} ${APT_CODE} ${COMPONENTS}
deb ${MIRROR_ROOT} ${APT_CODE}-updates ${COMPONENTS}
deb ${MIRROR_ROOT} ${APT_CODE}-backports ${COMPONENTS}
deb ${MIRROR_SEC} ${APT_CODE}-security ${COMPONENTS}
EOF
        fi
        # 经典 sources.list 与 deb822 并存会造成重复源, 切换镜像时清空主文件
        if [ -s /etc/apt/sources.list ] && srun grep -qE '^[[:space:]]*deb ' /etc/apt/sources.list; then
            srun cp /etc/apt/sources.list /etc/apt/sources.list.bak.initvps
            srun truncate -s 0 /etc/apt/sources.list
        fi
        if srun apt-get update; then
            APT_MIRROR_CN=true
            ok "已切换国内镜像源(Ubuntu ${APT_CODE})"
        else
            err "镜像源不可用, 回滚默认源"
            for bf in "${DEB822_FILE}.bak.initvps" "/etc/apt/sources.list.bak.initvps"; do
                if [ -f "$bf" ]; then
                    srun mv "$bf" "${bf%.bak.initvps}"
                fi
            done
            srun apt-get update
        fi
    elif [ "$ID" = "debian" ]; then
        MIRROR_ROOT="https://mirrors.cernet.edu.cn/debian"
        MIRROR_SEC="https://mirrors.cernet.edu.cn/debian-security"
        COMPONENTS="main contrib non-free non-free-firmware"
        DEB822_FILE="/etc/apt/sources.list.d/debian.sources"
        if [ -f "$DEB822_FILE" ]; then
            srun cp "$DEB822_FILE" "${DEB822_FILE}.bak.initvps"
            srun tee "$DEB822_FILE" >/dev/null <<EOF
Types: deb
URIs: ${MIRROR_ROOT}
Suites: ${APT_CODE} ${APT_CODE}-updates ${APT_CODE}-backports
Components: ${COMPONENTS}
Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg

Types: deb
URIs: ${MIRROR_SEC}
Suites: ${APT_CODE}-security
Components: ${COMPONENTS}
Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg
EOF
        else
            srun cp /etc/apt/sources.list /etc/apt/sources.list.bak.initvps
            srun tee /etc/apt/sources.list >/dev/null <<EOF
deb ${MIRROR_ROOT} ${APT_CODE} ${COMPONENTS}
deb ${MIRROR_ROOT} ${APT_CODE}-updates ${COMPONENTS}
deb ${MIRROR_ROOT} ${APT_CODE}-backports ${COMPONENTS}
deb ${MIRROR_SEC} ${APT_CODE}-security ${COMPONENTS}
EOF
        fi
        if srun apt-get update; then
            APT_MIRROR_CN=true
            ok "已切换国内镜像源(Debian ${APT_CODE})"
        else
            err "镜像源不可用, 回滚默认源"
            for bf in "${DEB822_FILE}.bak.initvps" "/etc/apt/sources.list.bak.initvps"; do
                if [ -f "$bf" ]; then
                    srun mv "$bf" "${bf%.bak.initvps}"
                fi
            done
            srun apt-get update
        fi
    else
        warn "仅支持 Ubuntu/Debian 源切换, 保持默认源"
    fi
else
    ok "保持系统默认源"
fi

# =============================================================================
msg "[2/13] 时间与时区"
if ask_yn "是否将时区设置为 Asia/Shanghai? [Y/n]: " y; then
    srun timedatectl set-timezone Asia/Shanghai
fi
if srun systemctl is-active chrony >/dev/null 2>&1 || srun systemctl is-active chronyd >/dev/null 2>&1; then
    ok "检测到 chrony, 时间同步交由 chrony 管理"
else
    if [ "$APT_MIRROR_CN" = true ]; then
        srun mkdir -p /etc/systemd/timesyncd.conf.d
        srun tee /etc/systemd/timesyncd.conf.d/00-initvps.conf >/dev/null <<'EOF'
[Time]
NTP=ntp.aliyun.com
FallbackNTP=ntp.ubuntu.com time1.cloud.tencent.com
EOF
    fi
    srun timedatectl set-ntp true
    srun systemctl enable --now systemd-timesyncd >/dev/null 2>&1 || true
    sleep 2
fi
ok "时区: $(srun timedatectl show -p Timezone --value 2>/dev/null) / NTP 已同步: $(srun timedatectl show -p NTPSynchronized --value 2>/dev/null)"

# =============================================================================
msg "[3/13] 系统更新与基础组件"
srun apt-get update
srun env DEBIAN_FRONTEND=noninteractive apt-get -y \
    -o Dpkg::Options::="--force-confdef" \
    -o Dpkg::Options::="--force-confold" upgrade
apt_install curl ca-certificates wget gnupg lsb-release

# =============================================================================
msg "[4/13] 用户检查"
TARGET_USER="root"
if [ "$(id -u)" -eq 0 ] && [ -z "${SUDO_USER:-}" ]; then
    if ask_yn "当前为 root, 是否创建新的普通用户(强烈推荐)? [Y/n]: " y; then
        read -rp "请输入新用户名: " NEW_USER
        [[ "$NEW_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "用户名不合法(小写字母/数字/下划线/连字符)"
        id "$NEW_USER" >/dev/null 2>&1 && die "用户 $NEW_USER 已存在"
        srun adduser "$NEW_USER"                       # 交互设置密码
        srun usermod -aG sudo "$NEW_USER"
        TARGET_USER="$NEW_USER"
        ok "用户 $NEW_USER 已创建并加入 sudo 组"
    else
        warn "跳过创建用户, 将以 root 继续配置"
    fi
else
    TARGET_USER="${SUDO_USER:-root}"
    ok "当前用户: $TARGET_USER"
fi
command -v sudo >/dev/null 2>&1 || apt_install sudo

# =============================================================================
msg "[5/13] SSH 加固"
SSHD_CONF="/etc/ssh/sshd_config"
SSHD_BAK="${SSHD_CONF}.bak.$(date +%Y%m%d%H%M%S)"
srun cp "$SSHD_CONF" "$SSHD_BAK"
SSH_CHANGED=false

CUR_PORT=$(srun sshd -T 2>/dev/null | awk 'tolower($1)=="port"{print $2; exit}')
CUR_PORT=${CUR_PORT:-22}

# 禁用 root 远程登录(仅当存在普通 sudo 用户时)
if [ "$TARGET_USER" != "root" ]; then
    srun sed -ri 's/^[#[:space:]]*PermitRootLogin\b.*/PermitRootLogin no/' "$SSHD_CONF"
    for f in /etc/ssh/sshd_config.d/*.conf; do
        [ -f "$f" ] || continue
        srun sed -ri 's/^[#[:space:]]*PermitRootLogin\b.*/PermitRootLogin no/' "$f"
    done
    srun grep -qE '^[[:space:]]*PermitRootLogin[[:space:]]+no' "$SSHD_CONF" \
        || echo 'PermitRootLogin no' | srun tee -a "$SSHD_CONF" >/dev/null
    srun id -nG "$TARGET_USER" | grep -qw sudo \
        || srun usermod -aG sudo "$TARGET_USER"
    SSH_CHANGED=true
    ok "已设置 PermitRootLogin no(root 仅可通过控制台/本机登录)"
fi

# 修改 SSH 端口
NEW_PORT=$(read_port "请输入新的 SSH 端口(建议 1024-65535, 回车保留 ${CUR_PORT}): " "$CUR_PORT")
if [ "$NEW_PORT" != "$CUR_PORT" ]; then
    if [ "$NEW_PORT" -lt 1024 ]; then
        die "SSH 端口建议使用 1024-65535"
    fi
    if port_listening "$NEW_PORT"; then
        die "端口 $NEW_PORT 已被占用, 请换一个"
    fi
    srun sed -ri 's/^([[:space:]]*Port[[:space:]]+[0-9]+[[:space:]]*)$/#\1/' "$SSHD_CONF"
    for f in /etc/ssh/sshd_config.d/*.conf; do
        [ -f "$f" ] || continue
        srun sed -ri 's/^([[:space:]]*Port[[:space:]]+[0-9]+[[:space:]]*)$/#\1/' "$f"
    done
    echo "Port $NEW_PORT" | srun tee -a "$SSHD_CONF" >/dev/null
    SSH_CHANGED=true
else
    NEW_PORT="$CUR_PORT"
fi
SSH_PORT="$NEW_PORT"

if [ "$SSH_CHANGED" = true ]; then
    # 若 UFW 已处于启用状态(重复运行场景), 先放行新端口再重启
    if srun ufw status 2>/dev/null | grep -q "Status: active"; then
        srun ufw allow "$SSH_PORT/tcp"
    fi
    srun sshd -t || {
        srun cp "$SSHD_BAK" "$SSHD_CONF"
        die "sshd 配置校验失败, 已回滚备份 $SSHD_BAK"
    }
    if restart_sshd "$SSH_PORT"; then
        ok "SSH 已在端口 $SSH_PORT 监听(当前会话不受影响, 请勿关闭本窗口)"
    else
        err "SSH 端口 $SSH_PORT 未成功监听, 回滚配置"
        srun cp "$SSHD_BAK" "$SSHD_CONF"
        restart_sshd "$CUR_PORT" || true
        die "SSH 配置已回滚为端口 $CUR_PORT, 请手动排查 $SSHD_BAK"
    fi
else
    ok "保留当前 SSH 端口 $SSH_PORT"
fi

# =============================================================================
msg "[6/13] 防火墙 UFW"
apt_install ufw
UFW_IPV6_CHANGED=false
if [ "$IPV6_SUPPORTED" = true ]; then
    if srun grep -qE '^IPV6=yes' /etc/default/ufw; then
        ok "UFW IPv6 双栈已开启(规则同时生效于 IPv4/IPv6)"
    else
        srun sed -ri 's/^[#\s]*IPV6[[:space:]]*=.*/IPV6=yes/' /etc/default/ufw
        srun grep -qE '^IPV6=yes' /etc/default/ufw \
            || echo 'IPV6=yes' | srun tee -a /etc/default/ufw >/dev/null
        UFW_IPV6_CHANGED=true
        ok "UFW IPv6 双栈已开启(规则同时生效于 IPv4/IPv6)"
    fi
else
    warn "内核未启用 IPv6, 仅配置 IPv4 规则; 恢复 IPv6 后需重新核对放行"
fi

UFW_ACTIVE=false
srun ufw status 2>/dev/null | grep -q "Status: active" && UFW_ACTIVE=true
if [ "$UFW_ACTIVE" = true ]; then
    warn "UFW 已在运行, 保留现有规则与默认策略, 仅确认 SSH 端口放行"
    srun ufw allow "$SSH_PORT/tcp"
    if [ "$UFW_IPV6_CHANGED" = true ]; then
        srun ufw disable
        srun ufw --force enable
    fi
else
    srun ufw default deny incoming
    srun ufw default allow outgoing
    srun ufw allow "$SSH_PORT/tcp"
    ok "已放行 SSH 端口 $SSH_PORT/tcp"
    if ask_yn "是否放行 80/443(HTTP/HTTPS, 部署网站用)? [y/N]: " n; then
        srun ufw allow http
        srun ufw allow https
    fi
    srun ufw --force enable
fi
srun ufw status verbose

# 人工验证关卡
warn "请勿关闭当前会话! 另开终端执行: ssh -p ${SSH_PORT} ${TARGET_USER}@<服务器IP>"
if ask_yn "新端口登录验证成功了吗? [Y/n]: " y; then
    ok "验证通过, 继续"
else
    warn "已自动关闭防火墙以便恢复访问, 排查后可重新运行本脚本"
    srun ufw disable
    exit 1
fi

# =============================================================================
msg "[7/13] Fail2ban"
apt_install fail2ban
srun tee /etc/fail2ban/jail.local >/dev/null <<'EOF'
[DEFAULT]
ignoreip = 127.0.0.1/8 ::1
bantime  = 3600
findtime = 600
maxretry = 5
backend  = systemd

[sshd]
enabled = true
EOF
srun systemctl restart fail2ban
srun systemctl enable fail2ban >/dev/null 2>&1 || true
sleep 2
srun fail2ban-client status || true
srun fail2ban-client status sshd || true

# =============================================================================
msg "[8/13] Swap 与 BBR"
if srun swapon --show=NAME --noheadings 2>/dev/null | grep -q .; then
    srun swapon --show 2>/dev/null || true
    ok "已有 Swap, 跳过创建"
else
    ROOT_FS=$(srun stat -f -c %T / 2>/dev/null || echo unknown)
    if [ "$ROOT_FS" = "btrfs" ]; then
        warn "根文件系统为 btrfs, swapfile 需专用子卷等额外配置, 跳过自动创建(可改用 ZRAM)"
    elif ask_yn "未检测到 Swap, 是否创建 Swap 文件? [Y/n]: " y; then
        SWAP_SIZE=$(read_size "Swap 大小(数字+M/G, 如 512M/1G/2G) [默认 1G]: " "1G")
        SWAP_MB=$(to_mb "$SWAP_SIZE")
        if srun fallocate -l "$SWAP_SIZE" /swapfile 2>/dev/null; then
            :
        else
            warn "fallocate 失败, 改用 dd 写入"
            srun dd if=/dev/zero of=/swapfile bs=1M count="$SWAP_MB" status=none
        fi
        srun chmod 600 /swapfile
        srun mkswap -F /swapfile
        srun swapon /swapfile
        srun grep -qE '^[[:space:]]*/swapfile[[:space:]]' /etc/fstab \
            || echo '/swapfile none swap sw 0 0' | srun tee -a /etc/fstab >/dev/null
        ok "Swap ${SWAP_SIZE} 已启用并写入 fstab(重启自动挂载)"
    else
        warn "跳过 Swap 创建"
    fi
fi

CUR_CC=$(srun sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo unknown)
if [ "$CUR_CC" = "bbr" ]; then
    ok "BBR 已启用, 跳过"
elif ask_yn "当前 TCP 拥塞控制: ${CUR_CC}, 是否启用原生 BBR? [Y/n]: " y; then
    if srun modprobe tcp_bbr 2>/dev/null; then
        srun tee /etc/sysctl.d/99-initvps-bbr.conf >/dev/null <<'EOF'
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
EOF
        srun sysctl --system >/dev/null 2>&1 || srun sysctl -p /etc/sysctl.d/99-initvps-bbr.conf
        ok "BBR 已启用: $(srun sysctl -n net.ipv4.tcp_congestion_control)"
    else
        warn "内核不支持 tcp_bbr, 跳过"
    fi
fi

# =============================================================================
msg "[9/13] 日志与磁盘保护"
if ask_yn "是否限制 systemd journal 日志容量(防占满磁盘)? [Y/n]: " y; then
    srun mkdir -p /etc/systemd/journald.conf.d
    srun tee /etc/systemd/journald.conf.d/00-initvps.conf >/dev/null <<'EOF'
[Journal]
SystemMaxUse=200M
SystemKeepFree=1G
MaxRetentionSec=30day
EOF
    srun systemctl restart systemd-journald
    ok "journal 日志已限额(最多 200M / 保底磁盘 1G / 留存 30 天)"
fi

# =============================================================================
msg "[10/13] 自动安全更新"
if ask_yn "是否启用自动安全更新(不自动重启服务器)? [Y/n]: " y; then
    apt_install unattended-upgrades
    srun tee /etc/apt/apt.conf.d/20auto-upgrades >/dev/null <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
    srun tee /etc/apt/apt.conf.d/61-initvps-security >/dev/null <<'EOF'
Unattended-Upgrade::Allowed-Origins {
    "${distro_id}:${distro_codename}-security";
};
Unattended-Upgrade::Automatic-Reboot "false";
EOF
    srun systemctl enable unattended-upgrades >/dev/null 2>&1 || true
    ok "自动安全更新已启用(仅安全源, 不自动重启)"
fi

# =============================================================================
msg "[11/13] Docker"
DOCKER_READY=false
if command -v docker >/dev/null 2>&1; then
    ok "Docker 已安装, 跳过"
    DOCKER_READY=true
elif ask_yn "是否使用官方脚本(get.docker.com)安装 Docker? [Y/n]: " y; then
    curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
    srun sh /tmp/get-docker.sh
    rm -f /tmp/get-docker.sh
    DOCKER_READY=true
else
    warn "跳过 Docker 安装"
fi
if [ "$DOCKER_READY" = true ]; then
    if [ "$TARGET_USER" != "root" ]; then
        srun usermod -aG docker "$TARGET_USER"
        warn "$TARGET_USER 已加入 docker 组, 重新登录后免 sudo 生效"
    fi
    srun docker --version
    srun docker compose version 2>/dev/null || true
fi

# =============================================================================
msg "[12/13] 1Panel"
PANEL_PORT="未安装"
if command -v 1panel >/dev/null 2>&1; then
    ok "1Panel 已安装, 跳过"
    PANEL_PORT="已安装(跳过)"
elif ask_yn "是否安装 1Panel 面板? [y/N]: " n; then
    # —— 代替官方脚本向用户收集参数并校验(规则与官方 install.sh 一致) ——
    read -rp "安装目录 [默认 /opt]: " P_DIR
    P_DIR="${P_DIR:-/opt}"
    [[ "$P_DIR" = /* && "$P_DIR" != *$'\n'* ]] || die "安装目录必须是绝对路径"
    P_PORT=$(read_port "面板端口 [默认 10086]: " "10086")
    port_listening "$P_PORT" && die "端口 $P_PORT 已被占用, 请换一个"
    P_ENT_DEF=$(gen_rand 10 | tr 'A-Z' 'a-z')
    read -rp "安全入口(3-30位 字母/数字/下划线) [默认 ${P_ENT_DEF}]: " P_ENT
    P_ENT="${P_ENT:-$P_ENT_DEF}"
    [[ "$P_ENT" =~ ^[a-zA-Z0-9_]{3,30}$ ]] || die "安全入口格式不合法"
    P_USER_DEF=$(gen_rand 10 | tr 'A-Z' 'a-z')
    read -rp "面板用户名(3-30位 字母/数字/下划线) [默认 ${P_USER_DEF}]: " P_USER
    P_USER="${P_USER:-$P_USER_DEF}"
    [[ "$P_USER" =~ ^[a-zA-Z0-9_]{3,30}$ ]] || die "用户名格式不合法"
    while true; do
        read -rsp "面板密码(8-30位, 直接回车自动生成): " P_PW; echo
        if [ -z "$P_PW" ]; then
            P_PW=$(gen_rand 16)
            echo -e "${C_G}已生成面板密码: ${P_PW}${C_N}  (请立即记录)"
            break
        fi
        if ! [[ "$P_PW" =~ ^[A-Za-z0-9_!@#$%*,.?]{8,30}$ ]]; then
            warn "密码格式不合法(8-30位, 仅 字母/数字/_!@#$%*,.?)"
            continue
        fi
        read -rsp "确认密码: " P_PW2; echo
        [ "$P_PW" = "$P_PW2" ] || { warn "两次输入不一致, 请重试"; continue; }
        break
    done

    # —— 非交互调用官方脚本(quick_start.sh 会透传参数给 install.sh) ——
    P_WORKDIR=$(mktemp -d)
    curl -fsSL https://resource.fit2cloud.com/1panel/package/v2/quick_start.sh \
        -o "$P_WORKDIR/quick_start.sh"
    if command -v docker >/dev/null 2>&1; then P_DOCKER_FLAG=n; else P_DOCKER_FLAG=y; fi
    if [ "$(id -u)" -eq 0 ]; then
        (cd "$P_WORKDIR" && PANEL_PASSWORD="$P_PW" bash quick_start.sh \
            --non-interactive --lang zh \
            --install-dir "$P_DIR" --port "$P_PORT" \
            --entrance "$P_ENT" --username "$P_USER" \
            --install-docker "$P_DOCKER_FLAG")
    else
        (cd "$P_WORKDIR" && sudo env PANEL_PASSWORD="$P_PW" bash quick_start.sh \
            --non-interactive --lang zh \
            --install-dir "$P_DIR" --port "$P_PORT" \
            --entrance "$P_ENT" --username "$P_USER" \
            --install-docker "$P_DOCKER_FLAG")
    fi
    rm -rf "$P_WORKDIR"

    # —— 安装后校验 ——
    if wait_port_listening "$P_PORT"; then
        ok "1Panel 端口 $P_PORT 已监听"
        PANEL_PORT="$P_PORT"
    else
        warn "面板端口未监听, 请检查上方安装日志(install.log)"
    fi
    if srun ufw status 2>/dev/null | grep -q "${P_PORT}/tcp"; then
        ok "UFW 已放行 ${P_PORT}/tcp"
    else
        warn "UFW 未放行面板端口, 自动补充规则"
        srun ufw allow "${P_PORT}/tcp"
    fi
    srun 1pctl user-info || true
fi

# =============================================================================
msg "[13/13] 初始化完成"
SWAP_INFO=$(srun swapon --show=NAME --noheadings 2>/dev/null | tr '\n' ' ')
echo "------------------------------------------------------------"
echo " 用户          : ${TARGET_USER}"
echo " SSH 端口      : ${SSH_PORT}"
echo " UFW           : 已启用(SSH ${SSH_PORT}/tcp, IPv6 双栈: $([ "$IPV6_SUPPORTED" = true ] && echo 是 || echo 否))"
echo " Fail2ban      : bantime=3600 findtime=600 maxretry=5 (sshd)"
echo " 镜像源        : $([ "$APT_MIRROR_CN" = true ] && echo "国内(中科大 CERNET)" || echo 系统默认)"
echo " 时区          : $(srun timedatectl show -p Timezone --value 2>/dev/null)"
echo " NTP 同步      : $(srun timedatectl show -p NTPSynchronized --value 2>/dev/null)"
echo " Swap          : ${SWAP_INFO:-无}"
echo " TCP 拥塞控制  : $(srun sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || echo unknown)"
echo " 自动安全更新  : $(srun dpkg -s unattended-upgrades >/dev/null 2>&1 && echo 已启用 || echo 未启用)"
echo " Docker        : $([ "$DOCKER_READY" = true ] && echo 已安装 || echo 未安装)"
echo " 1Panel        : ${PANEL_PORT}"
echo "------------------------------------------------------------"
warn "收尾检查:"
echo "  1. 云厂商安全组放行: ${SSH_PORT}/tcp$( [ "$PANEL_PORT" != "未安装" ] && [ "$PANEL_PORT" != "已安装(跳过)" ] && echo "、${PANEL_PORT}/tcp")"
echo "  2. 新终端验证: ssh -p ${SSH_PORT} ${TARGET_USER}@<服务器IP>"
if [ "$DOCKER_READY" = true ] && [ "$TARGET_USER" != "root" ]; then
    echo "  3. ${TARGET_USER} 重新登录后 docker 免 sudo 生效"
fi
echo "  4. 进阶 TCP 调优(tcpfit 等)风险高, 有明确瓶颈再手动运行, 勿与 BBR 叠加乱调"
echo "  5. IPv6 被禁用的机器, 恢复 IPv6 后需重新核对 UFW 双栈放行"
warn "脚本结束, 当前会话仍保持连接。"
exit 0
