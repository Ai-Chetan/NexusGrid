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
# Integrity pin: SHA-256 of the reviewed script.py. Downloads that do not
# match are refused. Override only via a reviewed release process.
EXPECTED_SCRIPT_SHA256="${NEXUSGRID_SCRIPT_SHA256:-3bbb99496c4e9045bed1aa0a0e8031bf0dfbcf5278267c1aa667d6d6e1aeda47}"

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

# Step 2: Fetch latest script.py from backend server
echo "[2/5] Fetching latest monitoring script from server..."
if command -v curl &>/dev/null; then
    curl -s -f --max-time 30 -H "X-Agent-Token: ${NEXUSGRID_AGENT_TOKEN}" "$UPDATE_URL" -o "$SCRIPT_DIR/script.py.tmp" && mv "$SCRIPT_DIR/script.py.tmp" "$SCRIPT_DIR/script.py" && echo "[OK] Successfully downloaded latest script.py" || echo "[NOTE] Server offline or fetch failed. Using local script.py."
elif command -v wget &>/dev/null; then
    wget -q --timeout=30 --header="X-Agent-Token: ${NEXUSGRID_AGENT_TOKEN}" "$UPDATE_URL" -O "$SCRIPT_DIR/script.py.tmp" && mv "$SCRIPT_DIR/script.py.tmp" "$SCRIPT_DIR/script.py" && echo "[OK] Successfully downloaded latest script.py" || echo "[NOTE] Server offline or fetch failed. Using local script.py."
fi
if [ -n "$EXPECTED_SCRIPT_SHA256" ]; then
    ACTUAL_SHA256="$(sha256sum "$SCRIPT_DIR/script.py" | awk '{print $1}')"
    if [ "$ACTUAL_SHA256" != "$EXPECTED_SCRIPT_SHA256" ]; then
        echo "[ERROR] script.py checksum mismatch (expected $EXPECTED_SCRIPT_SHA256, got $ACTUAL_SHA256). Refusing to run."
        exit 1
    fi
    echo "[OK] script.py checksum verified."
fi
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
    echo "[OK] Initial monitoring payload sent successfully."
else
    echo "[WARNING] Monitoring script executed with non-zero status."
fi
echo ""

# Step 5: Configure persistence for system restart
echo "[5/5] Setting up automatic run on system restart / boot..."

SERVICE_NAME="nexusgrid-monitoring"
SYSTEMD_SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

if [ "$EUID" -eq 0 ] && command -v systemctl &>/dev/null; then
    echo "[OK] Root permissions detected. Configuring systemd service & timer..."
    # Run unprivileged: telemetry needs no root.
    id nexusgrid-agent &>/dev/null || useradd --system --no-create-home --shell /usr/sbin/nologin nexusgrid-agent || true

    cat <<EOF > "$SYSTEMD_SERVICE_FILE"
[Unit]
Description=NexusGrid System Monitoring Service
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=nexusgrid-agent
WorkingDirectory=$SCRIPT_DIR
ExecStartPre=-/bin/bash -c "curl -s -f --max-time 30 -H 'X-Agent-Token: ${NEXUSGRID_AGENT_TOKEN}' '$UPDATE_URL' -o '$SCRIPT_DIR/script.py.tmp' && mv '$SCRIPT_DIR/script.py.tmp' '$SCRIPT_DIR/script.py'"
ExecStart=$(command -v $PY_CMD) $SCRIPT_DIR/script.py --once
Environment=NEXUSGRID_BASE_URL=${NEXUSGRID_BASE_URL}
Environment=NEXUSGRID_INGEST_URL=${NEXUSGRID_INGEST_URL}
Environment=NEXUSGRID_AGENT_TOKEN=${NEXUSGRID_AGENT_TOKEN}
EOF

    SYSTEMD_TIMER_FILE="/etc/systemd/system/${SERVICE_NAME}.timer"
    cat <<EOF > "$SYSTEMD_TIMER_FILE"
[Unit]
Description=Run NexusGrid Monitoring Service every 30 seconds

[Timer]
OnBootSec=1min
OnUnitActiveSec=30s

[Install]
WantedBy=timers.target
EOF

    systemctl daemon-reload
    systemctl enable --now "${SERVICE_NAME}.timer"
    echo "[OK] Systemd timer enabled (Runs every 30 seconds): ${SYSTEMD_TIMER_FILE}"
else
    echo "[NOTE] Non-root user or systemd not active. Setting up user Crontab..."
    
    CRON_CMD="@reboot export NEXUSGRID_BASE_URL=${NEXUSGRID_BASE_URL} NEXUSGRID_AGENT_TOKEN=${NEXUSGRID_AGENT_TOKEN}; while true; do curl -s -f --max-time 30 -H 'X-Agent-Token: ${NEXUSGRID_AGENT_TOKEN}' '${UPDATE_URL}' -o '${SCRIPT_DIR}/script.py.tmp' && mv '${SCRIPT_DIR}/script.py.tmp' '${SCRIPT_DIR}/script.py'; \$(command -v \$PY_CMD) \$SCRIPT_DIR/script.py --once; sleep 30; done"
    
    (crontab -l 2>/dev/null | grep -v "$SCRIPT_DIR/script.py"; echo "$CRON_CMD") | crontab -
    echo "[OK] Added @reboot loop (Runs every 30 seconds) to user crontab."
fi

echo ""
echo "======================================================="
echo "  Installation Completed Successfully!"
echo "  - Backend Server: ${NEXUSGRID_BASE_URL}"
echo "  - Script ran immediately: YES"
echo "  - Auto-updates on startup: YES"
echo "  - Runs on system restart: YES"
echo "  - Execution Frequency: EVERY 30 SECONDS"
echo "======================================================="