#!/usr/bin/env bash
# =======================================================
#   NexusGrid Monitoring Script Installer (Linux)
# =======================================================

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "======================================================="
echo "  NexusGrid Monitoring Script Installer (Linux)"
echo "======================================================="
echo ""

# =======================================================
# SERVER URL CONFIGURATION
# To switch to hosted Render backend, set NEXUSGRID_BASE_URL:
# NEXUSGRID_BASE_URL="https://nexusgrid.onrender.com"
# =======================================================
NEXUSGRID_BASE_URL="${NEXUSGRID_BASE_URL:-https://nexusgrid.onrender.com}"
NEXUSGRID_BASE_URL="${NEXUSGRID_BASE_URL%/}"
UPDATE_URL="${NEXUSGRID_BASE_URL}/api/agent/script.py?format=raw"
export NEXUSGRID_INGEST_URL="${NEXUSGRID_BASE_URL}/api/ingest/"
# Enrolled agents present the deployment token; downloads without it are rejected server-side.
export NEXUSGRID_AGENT_TOKEN="${NEXUSGRID_AGENT_TOKEN:-}"
if [ -z "$NEXUSGRID_AGENT_TOKEN" ]; then
    echo "[ERROR] NEXUSGRID_AGENT_TOKEN is not set, so the server would reject this machine."
    echo "Run:  NEXUSGRID_AGENT_TOKEN=your-token ./install_monitoring.sh"
    exit 1
fi
# Integrity pin: SHA-256 of the reviewed script.py. Downloads that do not
# match are refused. Override only via a reviewed release process.
EXPECTED_SCRIPT_SHA256="${NEXUSGRID_SCRIPT_SHA256:-eabe9655cbb3bd577dc79a7b940b14b8918e9e816904fdf99cb8503d2a5bd381}"

echo "[SERVER] Target Backend: ${NEXUSGRID_BASE_URL}"
echo ""

# Step 1: Detect Python 3
echo "[1/5] Checking Python 3 environment..."
if command -v python3 &>/dev/null; then
    PY_CMD="python3"
elif command -v python &>/dev/null; then
    PY_CMD="python"
else
    echo "[ERROR] Python 3 was not found. Please install python3 and pip."
    exit 1
fi

echo "[OK] Using Python command: $($PY_CMD --version)"
echo ""

# Step 2: Fetch script.py. It only replaces the local copy if its checksum matches.
echo "[2/5] Fetching monitoring script from server..."
TMP_SCRIPT="$SCRIPT_DIR/script.py.tmp"
file_sha256() { sha256sum < "$1" | awk '{print $1}'; }
if command -v curl &>/dev/null; then
    curl -s -f --max-time 30 -H "X-Agent-Token: ${NEXUSGRID_AGENT_TOKEN}" "$UPDATE_URL" -o "$TMP_SCRIPT" || rm -f "$TMP_SCRIPT"
elif command -v wget &>/dev/null; then
    wget -q --timeout=30 --header="X-Agent-Token: ${NEXUSGRID_AGENT_TOKEN}" "$UPDATE_URL" -O "$TMP_SCRIPT" || rm -f "$TMP_SCRIPT"
fi
if [ ! -f "$TMP_SCRIPT" ]; then
    echo "[NOTE] Server offline or download refused. Using local script.py."
elif [ "$(file_sha256 "$TMP_SCRIPT")" = "$EXPECTED_SCRIPT_SHA256" ]; then
    mv "$TMP_SCRIPT" "$SCRIPT_DIR/script.py"
    echo "[OK] Downloaded script.py."
else
    rm -f "$TMP_SCRIPT"
    echo "[NOTE] The server has a different script.py than this installer expects. Keeping the local copy."
fi
ACTUAL_SHA256="$(file_sha256 "$SCRIPT_DIR/script.py")"
if [ "$ACTUAL_SHA256" != "$EXPECTED_SCRIPT_SHA256" ]; then
    echo "[ERROR] script.py checksum mismatch (expected $EXPECTED_SCRIPT_SHA256, got $ACTUAL_SHA256). Refusing to run."
    exit 1
fi
echo "[OK] script.py checksum verified."
echo ""

# Step 3: Install required Python dependencies
echo "[3/5] Installing / verifying required dependencies..."
if $PY_CMD -m pip install --upgrade requests psutil &>/dev/null; then
    echo "[OK] Dependencies verified (requests, psutil)."
else
    echo "[NOTE] Standard pip install failed. Trying with --break-system-packages..."
    if $PY_CMD -m pip install --upgrade --break-system-packages requests psutil &>/dev/null; then
        echo "[OK] Dependencies verified (requests, psutil) using --break-system-packages."
    else
        echo "[NOTE] Installing without upgrade flag..."
        if $PY_CMD -m pip install requests psutil &>/dev/null; then
            echo "[OK] Dependencies verified (requests, psutil)."
        elif $PY_CMD -m pip install --break-system-packages requests psutil &>/dev/null; then
            echo "[OK] Dependencies verified (requests, psutil) using --break-system-packages."
        else
            echo "[WARNING] pip install failed. Attempting fallback to system package manager..."
            if command -v apt-get &>/dev/null; then
                apt-get update -y && apt-get install -y python3-requests python3-psutil || true
            elif command -v dnf &>/dev/null; then
                dnf install -y python3-requests python3-psutil || true
            elif command -v yum &>/dev/null; then
                yum install -y python3-requests python3-psutil || true
            fi
            echo "[OK] Dependencies installation completed via system package manager or verified."
        fi
    fi
fi
echo ""

# Step 4: Run monitoring script immediately after installation
echo "[4/5] Running monitoring script immediately..."
if $PY_CMD "$SCRIPT_DIR/script.py" --once; then
    FIRST_REPORT="YES"
    echo "[OK] The server accepted the first report."
else
    FIRST_REPORT="NO (see agent.log)"
    echo "[WARNING] The first report was not accepted. Check the server address and token, and see agent.log."
fi
echo ""

# Step 5: Configure persistence for system restart
echo "[5/5] Setting up automatic run on system restart / boot..."

SERVICE_NAME="nexusgrid-monitoring"
SYSTEMD_SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
PY_PATH="$(command -v "$PY_CMD")"

# Keep the token out of unit files, crontabs and process lists.
ENV_FILE="$SCRIPT_DIR/nexusgrid_agent.env"
rm -f "$ENV_FILE"
(umask 077; cat <<EOF > "$ENV_FILE"
NEXUSGRID_BASE_URL='${NEXUSGRID_BASE_URL}'
NEXUSGRID_INGEST_URL='${NEXUSGRID_INGEST_URL}'
NEXUSGRID_AGENT_TOKEN='${NEXUSGRID_AGENT_TOKEN}'
EOF
)

if [ "$EUID" -eq 0 ] && command -v systemctl &>/dev/null; then
    echo "[OK] Root permissions detected. Configuring systemd service & timer..."
    # Run unprivileged: telemetry needs no root.
    id nexusgrid-agent &>/dev/null || useradd --system --no-create-home --shell /usr/sbin/nologin nexusgrid-agent || true

    # Updates come only from re-running this installer, which checks the checksum.
    cat <<EOF > "$SYSTEMD_SERVICE_FILE"
[Unit]
Description=NexusGrid System Monitoring Service
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=nexusgrid-agent
WorkingDirectory=$SCRIPT_DIR
EnvironmentFile=$ENV_FILE
ExecStart="$PY_PATH" "$SCRIPT_DIR/script.py" --once
EOF

    SYSTEMD_TIMER_FILE="/etc/systemd/system/${SERVICE_NAME}.timer"
    cat <<EOF > "$SYSTEMD_TIMER_FILE"
[Unit]
Description=Run NexusGrid Monitoring Service every minute

[Timer]
OnBootSec=1min
OnUnitActiveSec=60s
AccuracySec=5s

[Install]
WantedBy=timers.target
EOF

    systemctl daemon-reload
    systemctl enable "${SERVICE_NAME}.timer"
    systemctl restart "${SERVICE_NAME}.timer"
    echo "[OK] Systemd timer enabled (runs every minute): ${SYSTEMD_TIMER_FILE}"
else
    echo "[NOTE] Non-root user or systemd not active. Setting up user Crontab..."

    RUN_CMD="set -a; . '$ENV_FILE'; set +a; exec '$PY_PATH' '$SCRIPT_DIR/script.py'"
    # "|| true": grep exits 1 on an empty crontab, which would stop the script.
    { crontab -l 2>/dev/null | grep -vF "$SCRIPT_DIR/script.py" || true; echo "@reboot $RUN_CMD"; } | crontab -
    # Replace a loop left by an earlier install, then start the new one now.
    pkill -f -- "$SCRIPT_DIR/script.py" 2>/dev/null || true
    nohup sh -c "$RUN_CMD" >/dev/null 2>&1 &
    echo "[OK] Added an @reboot entry to the user crontab and started the agent."
fi

echo ""
echo "======================================================="
echo "  Installation Completed Successfully!"
echo "  - Backend Server: ${NEXUSGRID_BASE_URL}"
echo "  - First report accepted: ${FIRST_REPORT}"
echo "  - Updates: re-run this installer"
echo "  - Runs on system restart: YES"
echo "  - Execution Frequency: EVERY MINUTE"
echo "======================================================="
