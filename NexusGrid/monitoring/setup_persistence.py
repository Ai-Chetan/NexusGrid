"""
NexusGrid Step-5 Setup Script
Called by install_monitoring.bat to:
  1. Write nexusgrid_config.bat (URL config for send_offline.bat)
  2. Create Task Scheduler XML for 1-minute monitoring loop + boot trigger
  3. Create Task Scheduler XML for shutdown/offline signal
  4. Register both tasks via schtasks
  5. Add a Registry Run entry only if the scheduled task is not permitted

Every entry starts run_silent.vbs. The task retries each minute, and script.py
exits if it is already running, so there is always exactly one reporting loop.
"""
import os
import sys
import subprocess

script_dir  = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
base_url    = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2].strip() else "https://nexusgrid.onrender.com"
python_exe  = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3].strip() else sys.executable
pythonw_exe = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4].strip() else python_exe

# Read APPDATA from environment directly — avoids spaces-in-path argument issues
appdata = os.environ.get('APPDATA', '')
startup_folder = os.path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')

def p(msg): print(msg, flush=True)

# ── 1. Write nexusgrid_config.bat ────────────────────────────────────────────
config_bat = os.path.join(script_dir, "nexusgrid_config.bat")
agent_token = os.environ.get('NEXUSGRID_AGENT_TOKEN', '')
with open(config_bat, "w", newline="") as f:
    f.write(f'set "NEXUSGRID_BASE_URL={base_url}"\r\n')
    f.write(f'set "NEXUSGRID_AGENT_TOKEN={agent_token}"\r\n')
    f.write(f'set "PYTHON_EXE={python_exe}"\r\n')
    f.write(f'set "PYTHONW_EXE={pythonw_exe}"\r\n')

# ── 2. Write monitoring Task Scheduler XML ───────────────────────────────────
task_xml = os.path.join(script_dir, "nexusgrid_task.xml")
vbs_path  = os.path.join(script_dir, "run_silent.vbs")
monitoring_xml = f"""<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    <TimeTrigger>
      <Repetition>
        <Interval>PT1M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
    <BootTrigger>
      <Enabled>true</Enabled>
    </BootTrigger>
    <LogonTrigger>
      <Enabled>true</Enabled>
    </LogonTrigger>
  </Triggers>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Hidden>true</Hidden>
  </Settings>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Actions>
    <Exec>
      <Command>wscript.exe</Command>
      <Arguments>"{vbs_path}"</Arguments>
      <WorkingDirectory>{script_dir}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>"""

with open(task_xml, "w", encoding="utf-16") as f:
    f.write(monitoring_xml)

# ── 3. Write offline/shutdown Task Scheduler XML ─────────────────────────────
offline_xml_path  = os.path.join(script_dir, "nexusgrid_offline_task.xml")
offline_bat_path  = os.path.join(script_dir, "send_offline.bat")
offline_xml = f"""<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    <EventTrigger>
      <Enabled>true</Enabled>
      <Subscription>&lt;QueryList&gt;&lt;Query Id="0" Path="System"&gt;&lt;Select Path="System"&gt;*[System[Provider[@Name='User32'] and (EventID=1074)]]&lt;/Select&gt;&lt;/Query&gt;&lt;/QueryList&gt;</Subscription>
    </EventTrigger>
    <EventTrigger>
      <Enabled>true</Enabled>
      <Subscription>&lt;QueryList&gt;&lt;Query Id="0" Path="System"&gt;&lt;Select Path="System"&gt;*[System[Provider[@Name='Microsoft-Windows-Winlogon'] and (EventID=7002)]]&lt;/Select&gt;&lt;/Query&gt;&lt;/QueryList&gt;</Subscription>
    </EventTrigger>
    <SessionStateChangeTrigger>
      <StateChange>RemoteDisconnect</StateChange>
      <Enabled>true</Enabled>
    </SessionStateChangeTrigger>
  </Triggers>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT1M</ExecutionTimeLimit>
    <Hidden>true</Hidden>
  </Settings>
  <Actions>
    <Exec>
      <Command>cmd.exe</Command>
      <Arguments>/c "{offline_bat_path}"</Arguments>
      <WorkingDirectory>{script_dir}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>"""

with open(offline_xml_path, "w", encoding="utf-16") as f:
    f.write(offline_xml)

# ── 4. Register tasks via schtasks ───────────────────────────────────────────
r1 = subprocess.run(
    ["schtasks", "/create", "/tn", "NexusGridMonitoring", "/xml", task_xml, "/f"],
    capture_output=True, timeout=60
)
if r1.returncode == 0:
    p("[OK] Task Scheduler job 'NexusGridMonitoring' created - starts on boot/logon and restarts the agent if it stops")
    os.remove(task_xml)
else:
    p(f"[NOTE] Task Scheduler refused the monitoring task: {r1.stderr.decode(errors='replace').strip()} Falling back to a Registry Run entry...")
    try: os.remove(task_xml)
    except Exception: pass

r2 = subprocess.run(
    ["schtasks", "/create", "/tn", "NexusGridOffline", "/xml", offline_xml_path, "/f"],
    capture_output=True, timeout=60
)
if r2.returncode == 0:
    p("[OK] Task Scheduler job 'NexusGridOffline' created - sends offline signal on shutdown/logoff (EventID 1074/7002)")
    os.remove(offline_xml_path)
else:
    p(f"[NOTE] Task Scheduler refused the shutdown task: {r2.stderr.decode(errors='replace').strip()}")
    try: os.remove(offline_xml_path)
    except Exception: pass

# ── 5. Registry Run fallback ─────────────────────────────────────────────────
# Older installers added a Startup entry and a Registry entry that re-ran the
# whole installer at logon. Remove them; keep one entry only when needed.
for old in ("NexusGridMonitoring.bat", "NexusGridMonitoring.vbs"):
    try:
        os.remove(os.path.join(startup_folder, old))
    except OSError:
        pass

try:
    import winreg
    key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_SET_VALUE)
    if r1.returncode == 0:
        try:
            winreg.DeleteValue(key, "NexusGridMonitoring")
        except FileNotFoundError:
            pass
    else:
        winreg.SetValueEx(key, "NexusGridMonitoring", 0, winreg.REG_SZ, f'wscript.exe "{vbs_path}"')
        p("[OK] Added HKCU Registry Run entry: NexusGridMonitoring -> starts the agent at logon (silent)")
    winreg.CloseKey(key)
except Exception as e:
    p(f"[NOTE] Registry Run entry skipped: {e}")
