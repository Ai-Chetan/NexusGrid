"""NexusGrid launcher: keeps the agent (script.py) running and up to date.

The system starts this file, and this file starts the agent. About once an hour
it asks the server for a newer script.py. A new one is used only if

  * it carries a valid signature from the private key matching PUBLIC_KEY, which
    is kept off the server (see sign_agent.py), and
  * its VERSION is higher than the one installed.

The new agent must then get a report accepted by the server. If it keeps
stopping, or cannot report while the server is reachable, the previous agent is
put back and that version is not tried again.

This file never updates itself, so that a bad agent cannot break updating and
nobody can replace the key. Changing it means running the installer again.
"""
import base64
import json
import os
import platform
import random
import re
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone

import requests

# Ed25519 public key, in hex. Written by sign_agent.py.
PUBLIC_KEY = "79c20179ef9836a4d71b8bc36148afbf38c0b01e788148b101ec31132176f11f"
# Signed together with the script, so the signature is of no use for anything else.
SIGNED_PREFIX = b"nexusgrid-agent-update-v1\n"

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "script.py")
PREVIOUS = os.path.join(HERE, "script.prev.py")
STATE_FILE = os.path.join(HERE, "update.json")      # {"trial", "starts"} while trying a version, {"failed"} after going back
HEALTHY_FILE = os.path.join(HERE, "agent.healthy")  # the agent writes its version here when a report is accepted
AGENT_FILE = os.path.join(HERE, "agent.json")
LOCK_FILE = os.path.join(HERE, "launcher.lock")
LOG_FILE = os.path.join(HERE, "agent.log")
NO_WINDOW = 0x08000000 if platform.system() == "Windows" else 0

CHECK_INTERVAL = 3600
RESTART_DELAY = 20
TRIAL_STARTS = 3
TRIAL_SECONDS = 600
STOP_SECONDS = 90          # longer than the agent's 60-second restart warning
MAX_BYTES = 4_000_000


def log(message):
    line = f"{datetime.now(timezone(timedelta(hours=5, minutes=30))):%Y-%m-%d %H:%M:%S} [LAUNCHER] {message}"
    try:
        print(line)
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except (OSError, ValueError):
        pass


def read_bytes(path):
    try:
        with open(path, "rb") as f:
            return f.read()
    except OSError:
        return b""


def read_json(path):
    try:
        data = json.loads(read_bytes(path))
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def write_safely(path, data):
    """Replace a file in one step, so a power cut leaves the old or the new one, never half."""
    temporary = path + ".tmp"
    with open(temporary, "wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(temporary, path)


def version_of(source):
    found = re.findall(rb"^VERSION = (\d{1,9})$", source, re.M)
    return int(found[0]) if len(found) == 1 else None


def is_signed(source, signature):
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    try:
        Ed25519PublicKey.from_public_bytes(bytes.fromhex(PUBLIC_KEY)).verify(base64.b64decode(signature), SIGNED_PREFIX + source)
        return True
    except (InvalidSignature, ValueError, TypeError):
        return False


def ask_server(version, failed):
    """The server's answer about updates, or None if it did not give one."""
    agent = read_json(AGENT_FILE)
    try:
        # No redirects: the token must only ever go to the configured server.
        with requests.post(f"{agent['base_url']}/api/agent/update/", json={"version": version, "failed": failed},
                           headers={"X-Agent-Token": agent["token"]}, timeout=30, allow_redirects=False, stream=True) as response:
            if response.status_code != 200:
                log(f"Could not check for updates (status {response.status_code})")
                return None
            body = response.raw.read(MAX_BYTES + 1, decode_content=True)
        if len(body) > MAX_BYTES:
            raise ValueError("the answer is too large")
        data = json.loads(body)
        return data if isinstance(data, dict) else None
    except Exception as e:
        log(f"Could not check for updates: {e}")
        return None


class Launcher:
    def __init__(self):
        self.child = None
        self.next_start = 0.0
        self.deadline = 0.0
        # Spread out, so a lab switched on together does not ask all at once.
        self.next_check = time.monotonic() + random.uniform(5, 60)
        self.state = read_json(STATE_FILE)
        source = read_bytes(SCRIPT)
        if self.state.get("trial") and version_of(source) != self.state["trial"]:
            self.save({})              # stopped before the new file was in place
        if version_of(source) is None and version_of(read_bytes(PREVIOUS)) is not None:
            log("script.py is damaged. Putting the previous one back.")
            write_safely(SCRIPT, read_bytes(PREVIOUS))

    def save(self, state):
        self.state = state
        write_safely(STATE_FILE, json.dumps(state).encode())

    def start(self):
        trial = self.state.get("trial")
        if trial:
            if self.state.get("starts", 0) >= TRIAL_STARTS:
                self.roll_back("it keeps stopping")
            else:
                self.save({**self.state, "starts": self.state.get("starts", 0) + 1})
                self.deadline = time.monotonic() + TRIAL_SECONDS
        # The agent stops by itself when this pipe closes, so it never outlives the launcher.
        self.child = subprocess.Popen([sys.executable, "-I", SCRIPT, "--supervised"], cwd=HERE, stdin=subprocess.PIPE,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW)

    def stop(self):
        if self.child is None:
            return
        try:
            self.child.stdin.close()
        except OSError:
            pass
        try:
            self.child.wait(STOP_SECONDS)
        except subprocess.TimeoutExpired:
            self.child.kill()
            self.child.wait()
        self.child = None
        self.next_start = 0.0

    def update(self):
        installed = version_of(read_bytes(SCRIPT)) or 0
        failed = self.state.get("failed", 0)
        offer = (ask_server(installed, failed) or {}).get("update")
        if not isinstance(offer, dict):
            return
        source = str(offer.get("script") or "").encode()
        if not is_signed(source, offer.get("signature")):
            log("[WARNING] Refused an update: its signature is not valid.")
            return
        version = version_of(source)       # only now can anything in it be trusted
        if version is None or version <= max(installed, failed):
            return
        log(f"Updating the agent from version {installed} to {version}")
        self.stop()
        write_safely(PREVIOUS, read_bytes(SCRIPT))
        try:
            os.remove(HEALTHY_FILE)
        except OSError:
            pass
        self.save({"trial": version, "starts": 0})
        write_safely(SCRIPT, source)

    def roll_back(self, reason):
        trial = self.state["trial"]
        self.stop()
        write_safely(SCRIPT, read_bytes(PREVIOUS))
        self.save({"failed": trial})
        self.next_check = 0.0              # tell the server
        log(f"[WARNING] Version {trial} does not work here: {reason}. Back to version {version_of(read_bytes(SCRIPT))}.")

    def judge(self):
        """Keep or drop the version being tried."""
        trial = self.state["trial"]
        if read_bytes(HEALTHY_FILE).strip() == str(trial).encode():
            log(f"Version {trial} works. Update finished.")
            self.save({})
            self.next_check = 0.0          # tell the server
        elif time.monotonic() >= self.deadline:
            # With the server out of reach no version could report, so that proves nothing.
            if ask_server(trial, 0) is None:
                self.deadline = time.monotonic() + TRIAL_SECONDS
            else:
                self.roll_back("its reports do not arrive")

    def step(self):
        now = time.monotonic()
        if self.child is not None and self.child.poll() is not None:
            log(f"The agent stopped (code {self.child.returncode}). Starting it again soon.")
            self.child.stdin.close()
            self.child = None
            self.next_start = now + RESTART_DELAY
        if self.state.get("trial"):
            if self.child is not None:     # otherwise it has yet to be started
                self.judge()
        elif now >= self.next_check:
            self.next_check = now + CHECK_INTERVAL * random.uniform(0.9, 1.1)
            self.update()
        if self.child is None and time.monotonic() >= self.next_start:
            self.start()


def only_one():
    """The lock file, held until this process ends, or None if another launcher has it."""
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


def main():
    lock = only_one()
    if lock is None:
        return 0                           # already running; Windows tries again every minute
    launcher = Launcher()
    while True:
        try:
            launcher.step()
        except Exception as e:
            log(f"[ERROR] {type(e).__name__}: {e}")
            time.sleep(10)
        time.sleep(2)


if __name__ == "__main__":
    sys.exit(main())
