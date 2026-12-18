#!/usr/bin/env bash
# NexusGrid agent installer (Linux with systemd). Run as root:
#   sudo NEXUSGRID_AGENT_TOKEN=... bash install_monitoring.sh
# Keep this file together with launcher.py and script.py. The agent then updates
# itself (see launcher.py). Run this again to update launcher.py or repair.
set -euo pipefail

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET="/opt/nexusgrid"            # owned by root, so ordinary users cannot change what root runs
SERVICE="nexusgrid-monitoring"
BASE_URL="${NEXUSGRID_BASE_URL:-https://nexusgrid.onrender.com}"
# SHA-256 of the reviewed files. Written by sign_agent.py.
SCRIPT_SHA256="c1548baf9fc476b3b13acf2db6af94856b74f057cc2ae3f77406bdde32d4aff8"
LAUNCHER_SHA256="d1fc9d2710b653c7289bff8948d7cca3c08837fff7a71d4e8219342f53e83fa0"

fail() { echo "[ERROR] $*" >&2; exit 1; }

[ "$EUID" -eq 0 ] || fail "Run this as root: sudo bash install_monitoring.sh"
command -v systemctl >/dev/null || fail "This needs a Linux with systemd."
command -v python3 >/dev/null || fail "Python 3 is not installed."
python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || fail "Python 3.9 or newer is needed."

TOKEN="${NEXUSGRID_AGENT_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -t 0 ]; then
    read -r -p "Enrolment token: " TOKEN
fi
[ -n "$TOKEN" ] || fail "No enrolment token was given. It is the server's NEXUSGRID_AGENT_TOKEN."
matches() { [ "$(tr -d '\r' < "$SOURCE/$1" | sha256sum | awk '{print $1}')" = "$2" ] || fail "$1 does not match this installer. Get a fresh copy of the whole folder."; }
matches script.py "$SCRIPT_SHA256"
matches launcher.py "$LAUNCHER_SHA256"
! grep -q '^PUBLIC_KEY = ""' "$SOURCE/launcher.py" \
    || fail "There is no update key yet, so this computer could never be updated. Run sign_agent.py first (see its first lines)."

echo "Server: $BASE_URL"
echo "[1/4] Stopping any earlier agent..."
systemctl disable --now "$SERVICE.timer" "$SERVICE.service" >/dev/null 2>&1 || true
rm -f "/etc/systemd/system/$SERVICE.timer"
for who in root "${SUDO_USER:-}"; do      # entries left by older installers
    if [ -n "$who" ] && crontab -u "$who" -l 2>/dev/null | grep -qE 'NEXUSGRID_|nexusgrid_agent'; then
        { crontab -u "$who" -l | grep -vE 'NEXUSGRID_|nexusgrid_agent' || true; } | crontab -u "$who" -
    fi
done

echo "[2/4] Installing to $TARGET ..."
install -d -o root -g root -m 755 "$TARGET"
for file in script.py launcher.py; do
    tr -d '\r' < "$SOURCE/$file" > "$TARGET/$file"
    chown root:root "$TARGET/$file"
    chmod 644 "$TARGET/$file"
done
rm -f "$TARGET/update.json" "$TARGET/script.prev.py" "$TARGET/agent.healthy"      # left by earlier updates
rm -rf "$TARGET/venv"
has_packages() { "$1" -c 'import requests, psutil, cryptography' >/dev/null 2>&1; }
if python3 -m venv "$TARGET/venv" >/dev/null 2>&1 \
    && "$TARGET/venv/bin/python" -m pip install --quiet --disable-pip-version-check 'requests>=2.31' 'psutil>=5.9' 'cryptography>=42' \
    && has_packages "$TARGET/venv/bin/python"; then
    PYTHON="$TARGET/venv/bin/python"
else
    rm -rf "$TARGET/venv"
    PYTHON="$(command -v python3)"
    if ! has_packages "$PYTHON"; then
        echo "      Using the system's own packages instead."
        if command -v apt-get >/dev/null; then apt-get update -qq && apt-get install -y -qq python3-requests python3-psutil python3-cryptography >/dev/null
        elif command -v dnf >/dev/null; then dnf install -y -q python3-requests python3-psutil python3-cryptography
        elif command -v yum >/dev/null; then yum install -y -q python3-requests python3-psutil python3-cryptography
        elif command -v zypper >/dev/null; then zypper -n -q install python3-requests python3-psutil python3-cryptography
        fi
    fi
    has_packages "$PYTHON" || fail "Could not install the Python packages requests, psutil and cryptography."
fi

echo "[3/4] Enrolling this computer..."
NEXUSGRID_BASE_URL="$BASE_URL" NEXUSGRID_AGENT_TOKEN="$TOKEN" "$PYTHON" "$TARGET/script.py" --enroll \
    || fail "Enrolment failed. The reason is above."
# From here on the computer uses its own token, never the shared one.
unset NEXUSGRID_AGENT_TOKEN NEXUSGRID_BASE_URL
if "$PYTHON" "$TARGET/script.py" --once; then
    RESULT="The server accepted the first report; this computer should show as online."
else
    RESULT="The first report was not accepted: see $TARGET/agent.log"
fi

echo "[4/4] Starting the agent, now and at every startup..."
cat > "/etc/systemd/system/$SERVICE.service" <<EOF
[Unit]
Description=NexusGrid agent
After=network-online.target
Wants=network-online.target

[Service]
# Root: it has to see every user's apps and carry out restart, log-off and lock.
ExecStart=$PYTHON $TARGET/launcher.py
ExecStopPost=-$PYTHON $TARGET/script.py --offline
Restart=always
RestartSec=10
NoNewPrivileges=yes
ProtectSystem=full
ProtectHome=read-only

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "$SERVICE.service" >/dev/null 2>&1
systemctl restart "$SERVICE.service"
echo
echo "Installed. $RESULT"
echo "The agent updates itself from now on."
echo "To remove: systemctl disable --now $SERVICE && rm -rf $TARGET /etc/systemd/system/$SERVICE.service"
