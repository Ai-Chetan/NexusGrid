"""NexusGrid agent: runs on each lab machine.

Installed by install_monitoring.bat (Windows, as SYSTEM) or install_monitoring.sh
(Linux, as root). It only makes outgoing requests to the server:

  * once a minute, a health report;
  * who is signed in and which apps they run, only while the administrator has
    activity tracking switched on;
  * every 15 seconds, a check for remote actions, only while those are switched
    on. It can do the fixed list in ACTIONS and nothing else: there is no way to
    send it a command or a program to run.

launcher.py starts it and installs signed updates. After changing this file, run
sign_agent.py: computers refuse an unsigned version.

  script.py            report until stopped
  script.py --supervised   the same, but stop when standard input closes
  script.py --once     send one report
  script.py --enroll   swap the shared enrolment token for this machine's own
  script.py --offline  tell the server this machine is going down
"""
import html
import json
import os
import platform
import socket
import stat
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone, timedelta
from urllib.parse import urlsplit

import psutil
import requests

# Raised by sign_agent.py.
VERSION = 1

IS_WINDOWS = platform.system() == "Windows"
CREATE_NO_WINDOW = 0x08000000 if IS_WINDOWS else 0
IST = timezone(timedelta(hours=5, minutes=30))
HERE = os.path.dirname(os.path.abspath(__file__))
LOG_FILE = os.path.join(HERE, "agent.log")
MAX_LOG_BYTES = 1_000_000
# {"base_url", "hostname", "token"}: readable by administrators and the agent only.
AGENT_FILE = os.path.join(HERE, "agent.json")
# Tells launcher.py that this version can report.
HEALTHY_FILE = os.path.join(HERE, "agent.healthy")


def get_ist_now():
    return datetime.now(IST)


def log_event(message):
    log_line = f"{get_ist_now():%Y-%m-%d %H:%M:%S} {message}"
    print(log_line)
    try:
        if os.path.exists(LOG_FILE) and os.path.getsize(LOG_FILE) > MAX_LOG_BYTES:
            os.replace(LOG_FILE, LOG_FILE + ".1")
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(log_line + "\n")
    except OSError:
        pass


def _load_agent_file():
    try:
        with open(AGENT_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


_saved = _load_agent_file()
BASE_URL = (os.getenv("NEXUSGRID_BASE_URL") or _saved.get("base_url") or "https://nexusgrid.onrender.com").strip().rstrip("/")
# This machine's own token, or (before enrolment) the shared one.
AGENT_TOKEN = (_saved.get("token") or os.getenv("NEXUSGRID_AGENT_TOKEN") or "").strip()


def _post(path, body, timeout=10, token=None):
    # No redirects: the token must only ever go to the configured server.
    return requests.post(f"{BASE_URL}/api/{path}", json=body, headers={"X-Agent-Token": token or AGENT_TOKEN},
                         timeout=timeout, allow_redirects=False)


# ── Health report ───────────────────────────────────────────────────────────

def get_primary_ip():
    """Resolve host IP without requiring external connectivity."""
    try:
        hostname = socket.gethostname()
        return socket.gethostbyname(hostname)
    except Exception:
        return None


def get_gpu_info():
    """Return (available, stats) using native nvidia-smi / WMI query, avoiding broken GPUtil dependencies."""
    # 1. Try nvidia-smi (NVIDIA GPUs on Windows/Linux)
    try:
        cmd = [
            'nvidia-smi',
            '--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu',
            '--format=csv,noheader,nounits'
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=5, creationflags=CREATE_NO_WINDOW)
        if res.returncode == 0 and res.stdout.strip():
            gpu_data = []
            for line in res.stdout.strip().splitlines():
                parts = [p.strip() for p in line.split(',')]
                if len(parts) >= 6:
                    gpu_id = int(parts[0]) if parts[0].isdigit() else 0
                    gpu_name = parts[1]
                    gpu_load = float(parts[2]) if parts[2].replace('.', '', 1).isdigit() else 0.0
                    mem_used = float(parts[3]) if parts[3].replace('.', '', 1).isdigit() else 0.0
                    mem_total = float(parts[4]) if parts[4].replace('.', '', 1).isdigit() else 0.0
                    gpu_temp = float(parts[5]) if parts[5].replace('.', '', 1).isdigit() else None
                    mem_pct = (mem_used / mem_total * 100) if mem_total > 0 else 0.0
                    gpu_data.append({
                        "gpu_id": gpu_id,
                        "gpu_name": gpu_name,
                        "gpu_load_percent": gpu_load,
                        "gpu_memory_used": mem_used,
                        "gpu_memory_total": mem_total,
                        "gpu_memory_percent": round(mem_pct, 1),
                        "gpu_temperature": gpu_temp,
                    })
            if gpu_data:
                return True, gpu_data
    except Exception:
        pass

    # 2. Try Windows PowerShell WMI fallback for AMD / Intel / generic Windows GPUs
    if platform.system() == "Windows":
        try:
            ps_cmd = [
                'powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
                'Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM | ConvertTo-Json'
            ]
            res = subprocess.run(ps_cmd, capture_output=True, text=True, timeout=8, creationflags=CREATE_NO_WINDOW)
            if res.returncode == 0 and res.stdout.strip():
                data = json.loads(res.stdout)
                if isinstance(data, dict):
                    data = [data]
                gpu_data = []
                for idx, item in enumerate(data):
                    name = item.get('Name') or ''
                    if name and 'microsoft' not in name.lower() and 'basic render' not in name.lower():
                        ram_bytes = item.get('AdapterRAM') or 0
                        ram_mb = round(ram_bytes / (1024 * 1024), 2) if ram_bytes > 0 else 0
                        gpu_data.append({
                            "gpu_id": idx,
                            "gpu_name": name,
                            "gpu_load_percent": 0.0,
                            "gpu_memory_used": 0.0,
                            "gpu_memory_total": ram_mb,
                            "gpu_memory_percent": 0.0,
                            "gpu_temperature": None,
                        })
                if gpu_data:
                    return True, gpu_data
        except Exception:
            pass

    return False, None

def get_processor_name():
    """Return human-readable CPU brand name instead of raw architecture family string."""
    sys_type = platform.system()
    if sys_type == 'Windows':
        try:
            import winreg
            key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r'HARDWARE\DESCRIPTION\System\CentralProcessor\0')
            name, _ = winreg.QueryValueEx(key, 'ProcessorNameString')
            if name and name.strip():
                return name.strip()
        except Exception:
            pass
    elif sys_type == 'Linux':
        try:
            with open('/proc/cpuinfo', 'r') as f:
                for line in f:
                    if 'model name' in line:
                        return line.split(':', 1)[1].strip()
        except Exception:
            pass
    elif sys_type == 'Darwin':
        try:
            return subprocess.check_output(['sysctl', '-n', 'machdep.cpu.brand_string'], text=True, creationflags=CREATE_NO_WINDOW).strip()
        except Exception:
            pass
    return platform.processor() or 'Unknown Processor'


def get_total_disk_info():
    """Aggregate storage across all mounted local physical/fixed drives instead of single mountpoint."""
    total, used, free = 0, 0, 0
    seen_devs = set()
    for p in psutil.disk_partitions(all=False):
        if 'cdrom' in p.opts or not p.fstype or p.device in seen_devs:
            continue
        try:
            u = psutil.disk_usage(p.mountpoint)
            total += u.total
            used += u.used
            free += u.free
            seen_devs.add(p.device)
        except Exception:
            continue
    if total == 0:
        try:
            u = psutil.disk_usage(os.path.abspath(os.sep))
            total, used, free = u.total, u.used, u.free
        except Exception:
            pass
    pct = round((used / total) * 100, 1) if total > 0 else 0.0
    return {
        "disk_total": round(total / (1024 ** 3), 2),
        "disk_used": round(used / (1024 ** 3), 2),
        "disk_free": round(free / (1024 ** 3), 2),
        "disk_usage_percent": pct,
    }


def get_system_info():
    try:
        vm = psutil.virtual_memory()
        swap = psutil.swap_memory()
        disk_io = psutil.disk_io_counters() or type('IO', (), {'read_bytes': 0, 'write_bytes': 0})()
        net_io = psutil.net_io_counters() or type('NET', (), {'bytes_sent': 0, 'bytes_recv': 0})()
        cpu_freq = psutil.cpu_freq()
        disk_info = get_total_disk_info()
        processor_name = get_processor_name()
        gpu_available, gpu_stats = get_gpu_info()

        # Accurately compute memory metrics matching OS Task Manager
        mem_total = round(vm.total / (1024 ** 3), 2)
        mem_avail = round(vm.available / (1024 ** 3), 2)
        mem_used = round((vm.total - vm.available) / (1024 ** 3), 2)
        mem_pct = round(((vm.total - vm.available) / vm.total) * 100, 1) if vm.total > 0 else 0.0

        try:
            cpu_load_avg = list(os.getloadavg()) if hasattr(os, "getloadavg") else None
        except Exception:
            cpu_load_avg = None

        # Top processes (by CPU). The first reading of each process is always 0, so
        # start the count, wait the second that the machine's own reading needs, then read.
        for _ in psutil.process_iter(['cpu_percent']):
            pass
        cpu_usage = psutil.cpu_percent(interval=1)
        processes = [p.info for p in psutil.process_iter(['pid', 'name', 'cpu_percent', 'memory_percent']) if p.pid != 0]
        top_processes = sorted(processes, key=lambda x: x['cpu_percent'] or 0, reverse=True)[:5]

        logged_in_users = sorted({u.name for u in _signed_in()})

        system_info = {
            # Basic system info
            "hostname": socket.gethostname(),  # unit: text
            "ip_address": get_primary_ip(),  # unit: IPv4/IPv6 string
            "system": platform.system(),  # unit: text
            "version": platform.version(),  # unit: text
            "release": platform.release(),  # unit: text
            "machine": platform.machine(),  # unit: text
            "processor": processor_name,  # unit: text (brand name e.g., 12th Gen Intel Core i5-12450H)
            "architecture": platform.architecture()[0],  # unit: text (e.g., 64bit)

            # CPU
            "cpu_physical_cores": psutil.cpu_count(logical=False),  # unit: count
            "cpu_total_cores": psutil.cpu_count(logical=True),  # unit: count
            "cpu_max_freq": cpu_freq.max if cpu_freq else None,  # unit: MHz
            "cpu_min_freq": cpu_freq.min if cpu_freq else None,  # unit: MHz
            "cpu_current_freq": cpu_freq.current if cpu_freq else None,  # unit: MHz
            "cpu_usage": cpu_usage,  # unit: percent (0-100)
            "cpu_load_avg": cpu_load_avg,  # unit: load average (1m, 5m, 15m)

            # Memory
            "memory_total": mem_total,  # unit: GB
            "memory_available": mem_avail,  # unit: GB
            "memory_used": mem_used,  # unit: GB
            "memory_usage_percent": mem_pct,  # unit: percent (0-100)

            # Swap (important for AI)
            "swap_total": round(swap.total / (1024 ** 3), 2),  # unit: GB
            "swap_used": round(swap.used / (1024 ** 3), 2),  # unit: GB
            "swap_usage_percent": swap.percent,  # unit: percent (0-100)

            # Disk (Aggregated across all physical drives C:, D:, etc.)
            "disk_total": disk_info["disk_total"],  # unit: GB
            "disk_used": disk_info["disk_used"],  # unit: GB
            "disk_free": disk_info["disk_free"],  # unit: GB
            "disk_usage_percent": disk_info["disk_usage_percent"],  # unit: percent (0-100)

            # Disk I/O (AI workloads heavy here)
            "disk_read_bytes": disk_io.read_bytes,  # unit: bytes
            "disk_write_bytes": disk_io.write_bytes,  # unit: bytes

            # Network
            "bytes_sent": net_io.bytes_sent,  # unit: bytes
            "bytes_received": net_io.bytes_recv,  # unit: bytes

            # Process insights (AI processes detection)
            "top_processes": top_processes,  # unit: list of process objects

            # GPU metrics (if available)
            "gpu_available": gpu_available,  # unit: boolean
            "gpu_stats": gpu_stats,  # unit: list/dict (GPU metrics)

            # Users
            "users_count": len(logged_in_users),  # unit: count
            "logged_in_users": ", ".join(logged_in_users),  # unit: comma-separated usernames

            # Uptime – populated by the main loop via _uptime_tick() (counter-based)
            "boot_time": None,  # unit: unix timestamp – set by caller
            "uptime_seconds": None,  # unit: seconds – set by caller

            # Timestamp (IST)
            "timestamp": get_ist_now().strftime("%Y-%m-%d %H:%M:%S")  # unit: datetime string in IST (YYYY-MM-DD HH:MM:SS)
        }

        return system_info

    except Exception as e:
        log_event(f"[ERROR] Error fetching system info: {e}")
        return {}


# ── Uptime today ────────────────────────────────────────────────────────────

DAILY_UPTIME_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "daily_uptime.json")

def _get_daily_uptime():
    """
    Calculates the total time the PC has been ON during the current calendar day.
    Resets at midnight local time. Handles sleep/resume and unexpected restarts.
    Returns:
        tuple: (current_uptime_seconds, today_uptime_seconds, today_uptime_formatted, today_date)
    """
    try:
        now_dt = datetime.now()
        now_ts = now_dt.timestamp()
        today_date_str = now_dt.strftime("%Y-%m-%d")
        boot_time_ts = psutil.boot_time()
        
        current_uptime_seconds = int(now_ts - boot_time_ts)
        
        midnight_dt = now_dt.replace(hour=0, minute=0, second=0, microsecond=0)
        midnight_ts = midnight_dt.timestamp()
        
        state = None
        if os.path.exists(DAILY_UPTIME_FILE):
            try:
                with open(DAILY_UPTIME_FILE, "r", encoding="utf-8") as f:
                    state = json.load(f)
            except Exception:
                pass
                
        if state is None:
            # First run ever (or corrupted file)
            if boot_time_ts >= midnight_ts:
                accumulated_uptime = now_ts - boot_time_ts
            else:
                accumulated_uptime = now_ts - midnight_ts
        else:
            saved_date = state.get("today_date", today_date_str)
            accumulated_uptime = state.get("today_uptime_seconds", 0.0)
            last_heartbeat_ts = state.get("last_heartbeat_timestamp", now_ts)
            last_boot_ts = state.get("last_boot_time", boot_time_ts)
            
            # Check if we crossed midnight
            if saved_date != today_date_str:
                accumulated_uptime = 0.0
                
                if abs(last_boot_ts - boot_time_ts) < 5:
                    # Same boot session, meaning PC was ON across midnight.
                    elapsed_total = now_ts - last_heartbeat_ts
                    if elapsed_total > 150: # Sleep detected across midnight
                        accumulated_uptime = 60.0
                    else:
                        accumulated_uptime = now_ts - midnight_ts
                else:
                    # New boot session today
                    if boot_time_ts >= midnight_ts:
                        accumulated_uptime = now_ts - boot_time_ts
                    else:
                        accumulated_uptime = now_ts - midnight_ts
            else:
                # Same day
                if abs(last_boot_ts - boot_time_ts) < 5:
                    # Same boot session
                    elapsed = now_ts - last_heartbeat_ts
                    if elapsed > 0:
                        if elapsed > 150:
                            # Sleep detected. Only add a normal tick interval.
                            accumulated_uptime += 60.0
                        else:
                            accumulated_uptime += elapsed
                else:
                    # New boot session today
                    elapsed_since_boot = now_ts - boot_time_ts
                    if elapsed_since_boot > 0:
                        accumulated_uptime += elapsed_since_boot
        
        accumulated_uptime = max(0.0, accumulated_uptime)
        
        # Save state
        new_state = {
            "today_date": today_date_str,
            "today_uptime_seconds": accumulated_uptime,
            "last_heartbeat_timestamp": now_ts,
            "last_boot_time": boot_time_ts
        }
        
        try:
            with open(DAILY_UPTIME_FILE, "w", encoding="utf-8") as f:
                json.dump(new_state, f)
        except Exception:
            pass
            
        acc_sec = int(accumulated_uptime)
        hours = acc_sec // 3600
        minutes = (acc_sec % 3600) // 60
        seconds = acc_sec % 60
        formatted = f"{hours:02d}:{minutes:02d}:{seconds:02d}"
        
        return current_uptime_seconds, acc_sec, formatted, today_date_str
        
    except Exception as e:
        try:
            log_event(f"[ERROR] Daily uptime calculation failed: {e}")
        except Exception:
            pass
        return None, None, None, None


# ── Who is signed in, and which apps they run ───────────────────────────────

# Programs inside the Windows folder are part of Windows, except these.
WINDOWS_APPS = {"notepad", "mspaint", "cmd", "powershell", "regedit", "taskmgr", "mstsc", "snippingtool", "calc", "write", "mmc"}
# Always running in the background; not something a person opened.
BACKGROUND = {
    "onedrive", "msedgewebview2", "phoneexperiencehost", "crossdeviceservice", "crossdeviceresume", "widgets",
    "widgetservice", "widgetboard", "yourphone", "gamebar", "gamebarftserver", "gamebarpresencewriter", "conhost",
    "openconsole", "crashpad_handler", "backgroundtaskhost", "microsoftedgeupdate", "googleupdate",
    "bash", "sh", "zsh", "dash", "fish", "sudo", "su", "login", "systemd", "(sd-pam)", "dbus-daemon", "dbus-broker",
    "dbus-run-session", "pipewire", "pipewire-pulse", "wireplumber", "pulseaudio", "gnome-shell", "gnome-keyring-daemon",
    "gnome-session-binary", "gnome-software", "gjs", "xorg", "xwayland", "ssh-agent", "sshd", "gpg-agent", "sleep",
    "kwin_x11", "kwin_wayland", "plasmashell", "kded5", "kded6", "evolution-alarm-notify", "update-notifier",
}
BACKGROUND_DIRS = ("/usr/libexec/", "/usr/lib/systemd/", "/usr/lib/gvfs/", "/usr/lib/evolution", "/usr/lib/x86_64-linux-gnu/")


def _short_user(name):
    return (name or "").replace("/", "\\").rsplit("\\", 1)[-1].strip()


def _app_name(name, exe):
    """The name to record for a running program, or None if it is not an app."""
    if not name or not exe:
        return None
    if IS_WINDOWS:
        short = name[:-4] if name.lower().endswith(".exe") else name
        windir = os.environ.get("SystemRoot", r"C:\Windows").lower() + "\\"
        if exe.lower().startswith(windir) and short.lower() not in WINDOWS_APPS:
            return None
    else:
        short = name
        if exe.startswith(BACKGROUND_DIRS):
            return None
    return None if short.lower() in BACKGROUND else short


def _signed_in():
    """psutil.users() without entries Linux leaves behind when a session is killed."""
    return [u for u in psutil.users() if u.name and (not getattr(u, "pid", None) or psutil.pid_exists(u.pid))]


def collect_activity():
    """What is true right now. Durations, not times, so a wrong clock does no harm."""
    now = time.time()
    logins, apps = {}, {}
    for u in _signed_in():
        name = _short_user(u.name)
        if name:
            logins[name] = max(logins.get(name, 0), now - u.started)
    people = {name.lower(): name for name in logins}
    for proc in psutil.process_iter(["name", "exe", "username", "create_time"]):
        info = proc.info
        user = people.get(_short_user(info["username"]).lower())
        app = _app_name(info["name"], info["exe"]) if user else None
        if app:
            apps[user, app] = max(apps.get((user, app), 0), now - (info["create_time"] or now))
    return {
        "logins": [{"user": u, "seconds": round(s)} for u, s in logins.items()],
        "apps": [{"user": u, "app": a, "seconds": round(s)} for (u, a), s in apps.items()],
    }


# ── Talking to the server ───────────────────────────────────────────────────

_marked = False


def _mark_healthy():
    global _marked
    if _marked:
        return
    try:
        with open(HEALTHY_FILE, "w", encoding="utf-8") as f:
            f.write(str(VERSION))
        _marked = True
    except OSError as e:
        log_event(f"[ERROR] Could not write {HEALTHY_FILE}: {e}")


def send_report(track_activity=False):
    """Send one report. Returns the server's settings, or None if it was not accepted."""
    info = get_system_info()
    if not info:
        return None
    info["boot_time"] = psutil.boot_time()
    info["uptime_seconds"] = max(0.0, time.time() - info["boot_time"])
    seconds, today, formatted, date = _get_daily_uptime()
    if seconds is not None:
        info.update(current_uptime_seconds=seconds, today_uptime_seconds=today, today_uptime_formatted=formatted, today_date=date)
    if track_activity:
        try:
            info["activity"] = collect_activity()
        except Exception as e:
            log_event(f"[ERROR] Could not read who is signed in: {e}")
    try:
        response = _post("ingest/", info)
    except requests.RequestException as e:
        log_event(f"[ERROR] Could not reach {BASE_URL}: {e}")
        return None
    if response.status_code != 200:
        log_event(f"[ERROR] The server refused the report (status {response.status_code}): {response.text[:200]}")
        return None
    _mark_healthy()
    log_event(f"[INFO] Report accepted | CPU: {info['cpu_usage']}% | RAM: {info['memory_usage_percent']}%")
    try:
        settings = response.json().get("settings")
    except ValueError:
        settings = None
    return settings if isinstance(settings, dict) else {}


def send_offline_signal():
    try:
        response = _post("offline/", {"hostname": socket.gethostname()}, timeout=3)
        log_event(f"[INFO] Sent the offline signal (status {response.status_code})")
    except requests.RequestException as e:
        log_event(f"[ERROR] Could not send the offline signal: {e}")


def enroll():
    """Get this machine its own token and save it. Returns an exit code."""
    hostname = socket.gethostname()
    shared = os.getenv("NEXUSGRID_AGENT_TOKEN", "").strip()
    if not shared:
        log_event("[ERROR] NEXUSGRID_AGENT_TOKEN (the enrolment token) is not set.")
        return 1
    try:
        response = _post("agent/enroll/", {"hostname": hostname}, timeout=90, token=shared)   # a sleeping server may need time
    except requests.RequestException as e:
        log_event(f"[ERROR] Could not reach {BASE_URL}: {e}")
        return 1
    if response.status_code == 409 and _saved.get("token") and _saved.get("hostname") == hostname and _saved.get("base_url") == BASE_URL:
        log_event("[INFO] This machine is already enrolled; keeping its token.")
        return 0
    if response.status_code != 201:
        log_event(f"[ERROR] Enrolment refused (status {response.status_code}): {response.text[:200]}")
        return 1
    # Lock the empty file down first, so the token is never readable by others.
    with open(AGENT_FILE, "w", encoding="utf-8"):
        pass
    if IS_WINDOWS:
        # SYSTEM, Administrators and the file's owner; by SID, so any Windows language works.
        subprocess.run([_system32("icacls.exe"), AGENT_FILE, "/inheritance:r", "/grant:r", "*S-1-5-18:F", "*S-1-5-32-544:F", "*S-1-3-4:F"],
                       check=True, capture_output=True, creationflags=CREATE_NO_WINDOW)
    else:
        os.chmod(AGENT_FILE, 0o600)
    with open(AGENT_FILE, "w", encoding="utf-8") as f:
        json.dump({"base_url": BASE_URL, "hostname": hostname, "token": response.json()["token"]}, f)
    log_event(f"[INFO] Enrolled {hostname} with {BASE_URL}")
    return 0


# ── Remote actions ──────────────────────────────────────────────────────────

POLL_INTERVAL = 15
WARN_SECONDS = 60          # people get this long to save before they lose their session
TEMP_AGE_SECONDS = 24 * 3600
_going_down = False        # stop reporting once a shutdown has begun
_timer = None              # a restart, shutdown or log-off that is counting down


class ActionError(Exception):
    """Why an action could not be done; shown in the action log."""


def _system32(name):
    return os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", name)


def _run(args, **kwargs):
    try:
        result = subprocess.run(args, capture_output=True, text=True, timeout=60, creationflags=CREATE_NO_WINDOW, **kwargs)
    except (OSError, subprocess.SubprocessError) as e:
        raise ActionError(f"{os.path.basename(args[0])}: {e}")
    if result.returncode != 0:
        raise ActionError(f"{os.path.basename(args[0])}: {(result.stderr or result.stdout).strip()[:200] or result.returncode}")


if IS_WINDOWS:
    import ctypes
    from ctypes import wintypes

    _wts = ctypes.WinDLL("wtsapi32", use_last_error=True)
    _advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    _userenv = ctypes.WinDLL("userenv", use_last_error=True)
    _kernel = ctypes.WinDLL("kernel32", use_last_error=True)

    class _SessionInfo(ctypes.Structure):
        _fields_ = [("SessionId", wintypes.DWORD), ("pWinStationName", wintypes.LPWSTR), ("State", ctypes.c_int)]

    _wts.WTSEnumerateSessionsW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD,
                                           ctypes.POINTER(ctypes.POINTER(_SessionInfo)), ctypes.POINTER(wintypes.DWORD)]
    _wts.WTSQuerySessionInformationW.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.c_int,
                                                 ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(wintypes.DWORD)]
    _wts.WTSFreeMemory.argtypes = [ctypes.c_void_p]
    _wts.WTSFreeMemory.restype = None
    _wts.WTSSendMessageW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, wintypes.DWORD, wintypes.LPWSTR,
                                     wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), wintypes.BOOL]
    _wts.WTSDisconnectSession.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL]
    _wts.WTSLogoffSession.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL]
    _wts.WTSQueryUserToken.argtypes = [wintypes.ULONG, ctypes.POINTER(wintypes.HANDLE)]
    _advapi.ImpersonateLoggedOnUser.argtypes = [wintypes.HANDLE]
    _userenv.GetUserProfileDirectoryW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    _kernel.CloseHandle.argtypes = [wintypes.HANDLE]

    def _check(ok, what):
        if not ok:
            raise ActionError(f"{what}: {ctypes.FormatError(ctypes.get_last_error()).strip()}")

    def _sessions():
        """[(session id, user name)] of everyone signed in, including locked sessions."""
        infos, count = ctypes.POINTER(_SessionInfo)(), wintypes.DWORD()
        _check(_wts.WTSEnumerateSessionsW(None, 0, 1, ctypes.byref(infos), ctypes.byref(count)), "Could not list sessions")
        try:
            ids = [infos[i].SessionId for i in range(count.value)]
        finally:
            _wts.WTSFreeMemory(infos)
        found = []
        for sid in ids:
            text, size = ctypes.c_void_p(), wintypes.DWORD()
            if _wts.WTSQuerySessionInformationW(None, sid, 5, ctypes.byref(text), ctypes.byref(size)):   # 5 = WTSUserName
                name = ctypes.wstring_at(text)
                _wts.WTSFreeMemory(text)
                if name:
                    found.append((sid, name))
        return found

    def _show(title, text, timeout=0):
        shown = 0
        for sid, _ in _sessions():
            answer = wintypes.DWORD()
            # Information icon, on top of other windows; does not wait for OK.
            if _wts.WTSSendMessageW(None, sid, title, len(title) * 2, text, len(text) * 2, 0x40 | 0x40000, timeout, ctypes.byref(answer), False):
                shown += 1
        return shown

    def _lock_all():
        # Disconnecting returns the screen to the sign-in page and keeps the session open,
        # which is what locking does. A SYSTEM process cannot call LockWorkStation for someone else.
        people = _sessions()
        for sid, _ in people:
            _check(_wts.WTSDisconnectSession(None, sid, False), "Could not lock")
        return len(people)

    def _log_off_all():
        for sid, _ in _sessions():
            _wts.WTSLogoffSession(None, sid, False)

    def _power_now(kind):
        _run([_system32("shutdown.exe"), "/r" if kind == "restart" else "/s", "/t", "0", "/f"])

    def _clear_temp_all():
        """Clear each signed-in person's own temp folder, acting as that person.

        Temp folders are writable by their owner, who could plant a link there to
        a system folder. Acting as them means nothing they could not delete
        themselves can be deleted.
        """
        removed = freed = 0
        for sid, _ in _sessions():
            token = wintypes.HANDLE()
            _check(_wts.WTSQueryUserToken(sid, ctypes.byref(token)), "Could not act as the signed-in user")
            try:
                size = wintypes.DWORD(1024)
                profile = ctypes.create_unicode_buffer(size.value)
                _check(_userenv.GetUserProfileDirectoryW(token, profile, ctypes.byref(size)), "Could not find the user's folder")
                _check(_advapi.ImpersonateLoggedOnUser(token), "Could not act as the signed-in user")
                try:
                    n, b = clear_old_files(os.path.join(profile.value, "AppData", "Local", "Temp"))
                finally:
                    if not _advapi.RevertToSelf():
                        os._exit(1)       # never carry on as somebody else; the scheduled task starts a fresh agent
                removed, freed = removed + n, freed + b
            finally:
                _kernel.CloseHandle(token)
        return removed, freed
else:
    def _sessions():
        return [(u.terminal, u.name) for u in _signed_in()]

    def _accounts():
        import pwd
        return [pwd.getpwnam(name) for name in sorted({name for _, name in _sessions()})]

    def _show(title, text, timeout=0):
        people = _accounts()
        if people:
            _run(["wall"], input=f"{title}\n{text}\n")        # text terminals
        for who in people:                                     # desktops
            bus = f"/run/user/{who.pw_uid}/bus"
            if os.path.exists(bus):
                try:
                    _run(["notify-send", "-u", "critical", "--", title, html.escape(text)], user=who.pw_uid, group=who.pw_gid,
                         extra_groups=[], env={"PATH": "/usr/bin:/bin", "DBUS_SESSION_BUS_ADDRESS": f"unix:path={bus}"})
                except ActionError as e:
                    log_event(f"[WARNING] {e}")
        return len(people)

    def _lock_all():
        people = len(_accounts())
        if people:
            _run(["loginctl", "lock-sessions"])
        return people

    def _log_off_all():
        for who in _accounts():
            _run(["loginctl", "terminate-user", who.pw_name])

    def _power_now(kind):
        _run(["systemctl", "reboot" if kind == "restart" else "poweroff"])

    def _clear_temp_all():
        """Clear each signed-in person's old files in /tmp, in a process running as that person."""
        removed = freed = 0
        for who in _accounts():
            try:
                out = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "--clear-temp", "/tmp"], check=True,
                                     capture_output=True, text=True, timeout=300, cwd="/", user=who.pw_uid, group=who.pw_gid,
                                     extra_groups=[], env={"PATH": "/usr/bin:/bin"}).stdout.split()
                removed, freed = removed + int(out[-2]), freed + int(out[-1])
            except (OSError, subprocess.SubprocessError, ValueError, IndexError) as e:
                raise ActionError(f"Could not clear files of {who.pw_name}: {e}")
        return removed, freed


def _is_link(entry):
    """Symbolic links, and Windows junctions, which is_symlink() does not report."""
    attributes = getattr(entry.stat(follow_symlinks=False), "st_file_attributes", 0)
    return entry.is_symlink() or bool(attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def clear_old_files(folder, cutoff=None):
    """Delete my own files not changed for a day. Returns (files removed, bytes freed)."""
    cutoff = cutoff or time.time() - TEMP_AGE_SECONDS
    removed = freed = 0
    try:
        entries = list(os.scandir(folder))
    except OSError:
        return 0, 0
    for entry in entries:
        try:
            if _is_link(entry):
                continue
            info = entry.stat(follow_symlinks=False)
            if hasattr(os, "getuid") and info.st_uid != os.getuid():
                continue
            if entry.is_dir(follow_symlinks=False):
                n, b = clear_old_files(entry.path, cutoff)
                removed, freed = removed + n, freed + b
                if info.st_mtime < cutoff:
                    os.rmdir(entry.path)      # only succeeds if it is empty
            elif info.st_mtime < cutoff:
                os.remove(entry.path)
                removed, freed = removed + 1, freed + info.st_size
        except OSError:
            continue                          # in use, or already gone
    return removed, freed


def _count_down(what, run, sender, note):
    """Warn whoever is signed in, then do it a minute later."""
    global _timer
    if _timer is not None and _timer.is_alive():
        raise ActionError("Another restart, shutdown or log-off is already counting down.")
    warned = _show(f"NexusGrid: message from {sender}", f"{what} in {WARN_SECONDS} seconds. Save your work now." + (f" {note}" if note else ""))

    def finish():
        global _going_down
        try:
            run()
        except Exception as e:
            _going_down = False
            log_event(f"[ERROR] {what}: {e}")

    _timer = threading.Timer(WARN_SECONDS if warned else 1, finish)
    _timer.start()
    return f"{what} in {WARN_SECONDS} seconds; {warned} signed in" if warned else f"{what} now; nobody signed in"


def _power(kind, sender, note):
    def run():
        global _going_down
        _going_down = True
        send_offline_signal()
        _power_now(kind)
    return _count_down("This computer will " + ("restart" if kind == "restart" else "shut down"), run, sender, note)


def _do_message(sender, text):
    shown = _show(f"NexusGrid: message from {sender}", text)
    if not shown:
        raise ActionError("Nobody is signed in.")
    return f"Shown to {shown} signed in"


def _do_lock(sender, text):
    if not _lock_all():
        raise ActionError("Nobody is signed in.")
    return "Locked"


def _do_logoff(sender, text):
    if not _sessions():
        raise ActionError("Nobody is signed in.")
    return _count_down("You will be logged off", _log_off_all, sender, text)


def _do_clear_temp(sender, text):
    if not _sessions():
        raise ActionError("Nobody is signed in, so there is no one's temporary folder to clear.")
    removed, freed = _clear_temp_all()
    return f"Removed {removed} files older than a day ({freed / 1024 ** 2:.1f} MB)"


ACTIONS = {
    "message": _do_message,
    "lock": _do_lock,
    "logoff": _do_logoff,
    "restart": lambda sender, text: _power("restart", sender, text),
    "shutdown": lambda sender, text: _power("shutdown", sender, text),
    "clear_temp": _do_clear_temp,
}


def _connection_is_safe():
    """Only take actions over HTTPS: on plain HTTP anyone on the network could send them."""
    url = urlsplit(BASE_URL)
    return url.scheme == "https" or url.hostname in ("localhost", "127.0.0.1", "::1")


def check_for_actions():
    """Run the actions waiting for this machine. Returns whether to keep asking."""
    try:
        response = _post("agent/commands/", {})
        if response.status_code != 200:
            log_event(f"[ERROR] Could not check for actions (status {response.status_code})")
            return False
        data = response.json()
    except (requests.RequestException, ValueError) as e:
        log_event(f"[ERROR] Could not check for actions: {e}")
        return True
    for command in data.get("commands", []):
        action = ACTIONS.get(command.get("action"))
        try:
            if action is None:
                raise ActionError("This agent does not know that action.")
            ok, detail = True, action(str(command.get("from") or "an administrator"), str(command.get("message") or "")[:300])
        except Exception as e:
            ok, detail = False, str(e) or type(e).__name__
        log_event(f"[INFO] Action {command.get('action')}: {'done' if ok else 'failed'} ({detail})")
        try:
            _post(f"agent/commands/{int(command['id'])}/result/", {"ok": ok, "detail": detail})
        except requests.RequestException as e:
            log_event(f"[ERROR] Could not report the result: {e}")
    return bool(data.get("remote_actions"))


# ── Running ─────────────────────────────────────────────────────────────────

REPORT_INTERVAL = 60
LOCK_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "agent.lock")


def _acquire_loop_lock():
    """Let only one reporting loop run per install folder.

    Returns the open file (keep it referenced; the OS releases the lock when the
    process ends, even after a crash), or None if another loop holds it.
    """
    handle = open(LOCK_FILE, "a+")
    try:
        if platform.system() == "Windows":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return handle
    except OSError:
        handle.close()
        return None


_stopping = threading.Event()


def _stop_with_launcher():
    """Wait for the launcher to close the pipe, on purpose or by ending."""
    try:
        while os.read(0, 1024):
            pass
    except OSError:
        pass
    _stopping.set()


def run_forever():
    settings, next_report = {}, 0.0
    while not _stopping.is_set():
        try:
            if not _going_down:
                if time.monotonic() >= next_report:
                    next_report = time.monotonic() + REPORT_INTERVAL
                    settings = send_report(bool(settings.get("track_activity"))) or {}
                    if settings.get("remote_actions") and not _connection_is_safe():
                        log_event("[WARNING] Remote actions need an https:// server address. Ignoring them.")
                        settings["remote_actions"] = False
                if settings.get("remote_actions"):
                    settings["remote_actions"] = check_for_actions()
        except Exception as e:
            log_event(f"[ERROR] {e}")
        _stopping.wait(max(1.0, min(POLL_INTERVAL, next_report - time.monotonic())))
    if _timer is not None:
        _timer.join()         # finish a restart or log-off people were already warned about


def main(args):
    if args[:1] == ["--clear-temp"] and len(args) == 2:
        print(*clear_old_files(args[1]))
        return 0
    if args == ["--enroll"]:
        return enroll()
    if not AGENT_TOKEN:
        log_event("[ERROR] This machine is not enrolled. Run the installer.")
        return 1
    if args == ["--offline"]:
        send_offline_signal()
        return 0
    if args == ["--once"]:
        return 0 if send_report() is not None else 1
    if args and args != ["--supervised"]:
        print(__doc__)
        return 2
    lock = _acquire_loop_lock()
    if lock is None:
        return 0          # already running
    if args:
        threading.Thread(target=_stop_with_launcher, daemon=True).start()
    run_forever()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
