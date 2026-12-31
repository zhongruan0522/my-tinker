#!/bin/bash
# Full slim-down + Edge + Remmina for fresh Ubuntu 26.04 (VMware guest)
# Safe list only: themes / portal / settings-daemon / keyring / file-roller untouched
# Usage: sudo bash slim_ubuntu.sh
set -e
export DEBIAN_FRONTEND=noninteractive

echo '== [0/9] stop auto-updater and fix dpkg state =='
systemctl stop unattended-upgrades 2>/dev/null || true
for i in $(seq 1 10); do
  pgrep -f 'unattended-upgr' >/dev/null 2>&1 || break
  sleep 3
done
dpkg --configure -a || true

echo '== [1/9] write apt sources (cernet mirror) =='
cat > /etc/apt/sources.list <<'SRCLIST'
deb mirror+https://mirrors.cernet.edu.cn/api/apt/mirrorlist/ubuntu resolute main restricted universe multiverse
deb mirror+https://mirrors.cernet.edu.cn/api/apt/mirrorlist/ubuntu resolute-updates main restricted universe multiverse
deb mirror+https://mirrors.cernet.edu.cn/api/apt/mirrorlist/ubuntu resolute-backports main restricted universe multiverse
deb mirror+https://mirrors.cernet.edu.cn/api/apt/mirrorlist/ubuntu?official_index=1 resolute-security main restricted universe multiverse
SRCLIST

echo '== [2/9] preselect lightdm + apt update =='
printf 'lightdm shared/default-x-display-manager select lightdm\n' | debconf-set-selections
apt-get update -y

echo '== [3/9] install XFCE + lightdm + Remmina =='
apt-get install -y xfce4 xfce4-goodies lightdm lightdm-gtk-greeter remmina
printf '/usr/sbin/lightdm\n' > /etc/X11/default-display-manager

echo '== [3b/9] install VMware autofit helper =='
# GNOME/mutter auto-applies the preferred mode on host window resize;
# XFCE does not, so run a small poller that applies it for XFCE.
cat > /usr/local/bin/vm-autofit <<'AF'
#!/bin/bash
sleep 8
while true; do
  INFO=$(xrandr --current 2>/dev/null) || { sleep 3; continue; }
  OUT=$(grep -E ' connected' <<< "$INFO" | head -n1 | awk '{print $1}')
  [ -n "$OUT" ] || { sleep 3; continue; }
  PREF=$(grep -E '^[[:space:]]*[0-9]+x[0-9]+' <<< "$INFO" | grep -F '+' | head -n1 | awk '{print $1}')
  CURR=$(grep -E '^[[:space:]]*[0-9]+x[0-9]+' <<< "$INFO" | grep -F '*' | head -n1 | awk '{print $1}')
  if [ -n "$PREF" ] && [ "$PREF" != "$CURR" ]; then
    xrandr --output "$OUT" --auto >/dev/null 2>&1
  fi
  sleep 2
done
AF
chmod +x /usr/local/bin/vm-autofit
cat > /etc/xdg/autostart/vm-autofit.desktop <<'AFD'
[Desktop Entry]
Type=Application
Name=VMware autofit
Comment=Apply preferred display mode when host window changes
Exec=/usr/local/bin/vm-autofit
NotShowIn=GNOME;
NoDisplay=true
AFD

echo '== [4/9] install Microsoft Edge =='
install -d -m 0755 /usr/share/keyrings
wget -qO- https://packages.microsoft.com/keys/microsoft.asc | gpg --dearmor -o /usr/share/keyrings/microsoft-edge.gpg
printf 'deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft-edge.gpg] https://packages.microsoft.com/repos/edge/ stable main\n' > /etc/apt/sources.list.d/microsoft-edge.list
apt-get update -y
apt-get install -y microsoft-edge-stable

echo '== [5/9] protect key parts from autoremove =='
for p in open-vm-tools open-vm-tools-desktop libgl1-mesa-dri fcitx5 fcitx5-chinese-addons update-manager; do
  apt-mark manual "$p" 2>/dev/null || true
done

echo '== [6/9] remove all snaps =='
for pass in 1 2 3 4; do
  for s in $(snap list 2>/dev/null | tail -n +2 | awk '{print $1}' | grep -vx 'snapd' || true); do
    snap remove "$s" 2>/dev/null || true
  done
done
for i in $(seq 1 10); do
  pgrep -f 'unattended-upgr' >/dev/null 2>&1 || break
  sleep 3
done
apt-get purge -y snapd
for m in $(mount | grep ' /snap/' | awk '{print $3}'); do
  umount "$m" 2>/dev/null || true
done
rm -rf /var/lib/snapd /var/snap /snap
apt-mark hold snapd || true

echo '== [7/9] purge GNOME core =='
apt-get purge -y ubuntu-desktop ubuntu-desktop-minimal gnome-shell gnome-session gdm3 || true
apt-get autoremove --purge -y

echo '== [8/9] purge leftover apps (safe list only) =='
apt-get purge -y xfce4-notes-plugin xfce4-sensors-plugin xfce4-dict xfce4-clipman-plugin xfburn sysprof || true
apt-get purge -y gnome-disk-utility gnome-logs baobab gnome-font-viewer gnome-characters gnome-calculator gnome-clocks seahorse gnome-initial-setup gnome-session-canberra gnome-remote-desktop gnome-user-docs gnome-user-docs-zh-hans gnome-text-editor gnome-bluetooth-sendto gnome-bluetooth-3-common gnome-online-accounts || true
apt-get purge -y nautilus ptyxis loupe yelp rygel tecla papers || true
apt-get purge -y 'libreoffice-*' || true
apt-get autoremove --purge -y

echo '== [9/9] verify =='
echo '--- default display manager ---'
cat /etc/X11/default-display-manager
echo '--- available sessions ---'
ls /usr/share/xsessions/
echo '--- snapd left? ---'
dpkg -l | grep -E '^ii +snapd' || echo 'snapd fully removed'
echo '--- lightdm enabled? ---'
systemctl is-enabled lightdm || true
echo '--- edge ---'
microsoft-edge-stable --version || true
echo '--- remmina ---'
remmina --version || true
echo
echo 'ALL DONE. Run: sudo reboot   (then pick Xfce Session in lightdm)'
