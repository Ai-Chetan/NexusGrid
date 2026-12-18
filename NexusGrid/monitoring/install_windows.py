"""Sets up the NexusGrid agent on Windows. Started by install_monitoring.bat.

The agent runs as SYSTEM from startup, whoever is signed in. Anyone who could
change its files would control the computer, so everything lives in Program
Files, where only administrators can write, and it uses a Python installed for
all users. After that the agent updates itself (see launcher.py). Run again to
update launcher.py or repair; it keeps the machine's token.
"""
import hashlib
import os
import shutil
import subprocess
import sys
from xml.sax.saxutils import escape

# SHA-256 of the reviewed files. Written by sign_agent.py.
SCRIPT_SHA256 = "c1548baf9fc476b3b13acf2db6af94856b74f057cc2ae3f77406bdde32d4aff8"
LAUNCHER_SHA256 = "d1fc9d2710b653c7289bff8948d7cca3c08837fff7a71d4e8219342f53e83fa0"

SOURCE = os.path.dirname(os.path.abspath(__file__))
PROGRAM_FILES = os.environ.get("ProgramFiles", r"C:\Program Files")
TARGET = os.path.join(PROGRAM_FILES, "NexusGrid")
SCRIPT = os.path.join(TARGET, "script.py")
LAUNCHER = os.path.join(TARGET, "launcher.py")
VENV = os.path.join(TARGET, "venv")
PYTHON = os.path.join(VENV, "Scripts", "python.exe")
PYTHONW = os.path.join(VENV, "Scripts", "pythonw.exe")
SYSTEM32 = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32")
SCHTASKS = os.path.join(SYSTEM32, "schtasks.exe")
POWERSHELL = os.path.join(SYSTEM32, "WindowsPowerShell", "v1.0", "powershell.exe")
AGENT_TASK, OFFLINE_TASK = "NexusGridMonitoring", "NexusGridOffline"


class InstallError(Exception):
    pass


def run(args, what, **kwargs):
    result = subprocess.run(args, capture_output=True, text=True, errors="replace", **kwargs)
    if result.returncode != 0:
        raise InstallError(f"{what}: {(result.stderr or result.stdout).strip()[-600:]}")


def task_xml(triggers, arguments, time_limit):
    return f"""<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>{triggers}</Triggers>
  <Principals>
    <Principal id="Agent">
      <UserId>S-1-5-18</UserId>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>{time_limit}</ExecutionTimeLimit>
    <Hidden>true</Hidden>
  </Settings>
  <Actions Context="Agent">
    <Exec>
      <Command>{escape(PYTHONW)}</Command>
      <Arguments>{escape(arguments)}</Arguments>
      <WorkingDirectory>{escape(TARGET)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>"""


def tasks():
    """{task name: definition}."""
    # The repeating trigger restarts the launcher if it ever stops; IgnoreNew and the
    # launcher's own lock make it do nothing while that is running.
    agent = """
    <BootTrigger><Enabled>true</Enabled></BootTrigger>
    <TimeTrigger>
      <Repetition><Interval>PT1M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>"""
    # Event 1074: someone or something started a shutdown or restart.
    offline = """
    <EventTrigger>
      <Enabled>true</Enabled>
      <Subscription>&lt;QueryList&gt;&lt;Query Id="0" Path="System"&gt;&lt;Select Path="System"&gt;*[System[Provider[@Name='User32'] and (EventID=1074)]]&lt;/Select&gt;&lt;/Query&gt;&lt;/QueryList&gt;</Subscription>
    </EventTrigger>"""
    return {
        AGENT_TASK: task_xml(agent, f'-I "{LAUNCHER}"', "PT0S"),
        OFFLINE_TASK: task_xml(offline, f'-I "{SCRIPT}" --offline', "PT1M"),
    }


def register_tasks():
    for name, xml in tasks().items():
        path = os.path.join(TARGET, name + ".xml")
        with open(path, "w", encoding="utf-16") as f:
            f.write(xml)
        try:
            run([SCHTASKS, "/create", "/tn", name, "/xml", path, "/f"], f"Could not create the scheduled task {name}")
        finally:
            os.remove(path)


def stop_agent():
    """Stop the agent and anything left by the older per-user installer."""
    for name in (AGENT_TASK, OFFLINE_TASK):
        subprocess.run([SCHTASKS, "/end", "/tn", name], capture_output=True)
        subprocess.run([SCHTASKS, "/delete", "/tn", name, "/f"], capture_output=True)
    # Only processes running these exact files. The paths go in through the environment.
    query = (
        "Get-CimInstance Win32_Process | Where-Object { $c = $_.CommandLine; $_.Name -match '^(wscript|pythonw?)\\.exe$' -and $c -and "
        "($env:NG_FILES -split '\\|' | Where-Object { $c.ToLower().Contains($_.ToLower()) }) } | "
        "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
    )
    files = [LAUNCHER, SCRIPT, os.path.join(SOURCE, "script.py"), os.path.join(SOURCE, "run_silent.vbs")]
    subprocess.run([POWERSHELL, "-NoProfile", "-Command", query], capture_output=True, env={**os.environ, "NG_FILES": "|".join(files)})

    startup = os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs", "Startup")
    for name in ("NexusGridMonitoring.vbs", "NexusGridMonitoring.bat"):
        try:
            os.remove(os.path.join(startup, name))
        except OSError:
            pass
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_SET_VALUE) as key:
            winreg.DeleteValue(key, "NexusGridMonitoring")
    except OSError:
        pass


def check():
    if sys.version_info < (3, 9):
        raise InstallError("Python 3.9 or newer is needed.")
    base = os.path.realpath(sys.base_prefix).lower()
    allowed = [os.path.realpath(os.environ[k]).lower() + "\\" for k in ("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432") if os.environ.get(k)]
    if not any(base.startswith(a) for a in allowed):
        raise InstallError(f"Python is in {sys.base_prefix}, where ordinary users may be able to change it. Reinstall it for all users (in Program Files).")
    if not os.environ.get("NEXUSGRID_AGENT_TOKEN", "").strip():
        raise InstallError("No enrolment token was given. It is the server's NEXUSGRID_AGENT_TOKEN.")
    files = {}
    for target, expected in ((SCRIPT, SCRIPT_SHA256), (LAUNCHER, LAUNCHER_SHA256)):
        name = os.path.basename(target)
        with open(os.path.join(SOURCE, name), "rb") as f:
            files[target] = f.read().replace(b"\r\n", b"\n")
        if hashlib.sha256(files[target]).hexdigest() != expected:
            raise InstallError(f"{name} does not match this installer. Get a fresh copy of the whole folder.")
    if b'PUBLIC_KEY = ""' in files[LAUNCHER]:
        raise InstallError("There is no update key yet, so this computer could never be updated. Run sign_agent.py first (see its first lines).")
    return files


def install():
    print("[1/5] Checking...")
    files = check()
    print("[2/5] Stopping any earlier agent...")
    stop_agent()
    print(f"[3/5] Installing to {TARGET} ...")
    os.makedirs(TARGET, exist_ok=True)
    for path, content in files.items():
        with open(path, "wb") as f:
            f.write(content)
    for name in ("update.json", "script.prev.py", "agent.healthy"):      # left by earlier updates
        if os.path.exists(os.path.join(TARGET, name)):
            os.remove(os.path.join(TARGET, name))
    # Rebuilt each time, so it always matches the Python that is installed now.
    shutil.rmtree(VENV, ignore_errors=True)
    run([sys.executable, "-I", "-m", "venv", VENV], "Could not prepare Python")
    run([PYTHON, "-I", "-m", "pip", "install", "--disable-pip-version-check", "requests>=2.31", "psutil>=5.9", "cryptography>=42"], "Could not install the Python packages")
    print("[4/5] Enrolling this computer...")
    if subprocess.run([PYTHON, "-I", SCRIPT, "--enroll"]).returncode != 0:
        raise InstallError("Enrolment failed. The reason is above.")
    # From here on the computer uses its own token, never the shared one.
    env = {k: v for k, v in os.environ.items() if not k.startswith("NEXUSGRID_")}
    accepted = subprocess.run([PYTHON, "-I", SCRIPT, "--once"], env=env).returncode == 0
    print("[5/5] Starting the agent, now and at every startup...")
    register_tasks()
    run([SCHTASKS, "/run", "/tn", AGENT_TASK], "Could not start the agent")
    print("\nInstalled. " + ("The server accepted the first report; this computer should show as online." if accepted
                             else f"The first report was not accepted: see {os.path.join(TARGET, 'agent.log')}"))
    print("The agent updates itself from now on.")


def uninstall():
    stop_agent()
    subprocess.run([PYTHON, "-I", SCRIPT, "--offline"])
    print(f"Stopped and removed from startup. To remove its files too, delete {TARGET}")
    print("(and reset this computer's agent on its NexusGrid page before installing it again).")


if __name__ == "__main__":
    try:
        {"install": install, "uninstall": uninstall}[sys.argv[1] if len(sys.argv) > 1 else "install"]()
    except InstallError as e:
        print(f"\n[ERROR] {e}")
        sys.exit(1)
