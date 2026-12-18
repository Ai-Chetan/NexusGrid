"""Sign a new version of the agent, so lab computers accept it as an update.

    python monitoring/sign_agent.py

Run it on your own computer after changing and testing script.py, then commit,
push and deploy. It raises VERSION, writes script.py.sig and updates the
checksums in the installers.

The first run creates the signing key, outside this project and protected by a
passphrase. Whoever has both can run anything on every lab computer, so never
put the key on the server or in Git. Back the file up: without it, the only way
to update is to run a new installer on every computer.
"""
import base64
import getpass
import hashlib
import json
import os
import re
import sys
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher  # noqa: E402

FOLDER = Path(__file__).resolve().parent
KEY_FILE = Path(os.environ.get("NEXUSGRID_SIGNING_KEY") or Path.home() / ".nexusgrid" / "agent-signing-key.pem")
PINNED_IN = ("install_windows.py", "install_monitoring.sh")


class SignError(Exception):
    pass


def read(path):
    return path.read_bytes().replace(b"\r\n", b"\n")


def substitute(path, pattern, replacement):
    text, count = re.subn(pattern, replacement, read(path), flags=re.M)
    if count != 1:
        raise SignError(f"{path.name}: expected one line matching {pattern.decode()}, found {count}")
    path.write_bytes(text)


def public_hex(key):
    return key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw).hex()


def create_key(key_file):
    print(f"Creating the signing key: {key_file}")
    passphrase = getpass.getpass("Choose a passphrase (12 characters or more): ")
    if len(passphrase) < 12:
        raise SignError("That passphrase is too short.")
    if getpass.getpass("Type it again: ") != passphrase:
        raise SignError("The passphrases are different.")
    key = Ed25519PrivateKey.generate()
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                            serialization.BestAvailableEncryption(passphrase.encode()))
    key_file.parent.mkdir(parents=True, exist_ok=True)
    with open(os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as f:
        f.write(pem)
    return key


def load_key(key_file):
    try:
        return serialization.load_pem_private_key(key_file.read_bytes(), getpass.getpass("Passphrase of the signing key: ").encode())
    except ValueError:
        raise SignError("Wrong passphrase.") from None


def sign(folder=FOLDER, key_file=KEY_FILE):
    trusted = re.search(rb'^PUBLIC_KEY = "([0-9a-f]*)"$', read(folder / "launcher.py"), re.M).group(1).decode()
    if key_file.exists():
        key = load_key(key_file)
    elif trusted:
        raise SignError(f"The signing key is missing: {key_file}\nRestore it from your backup. Computers already installed accept no other key.")
    else:
        key = create_key(key_file)
    if not trusted:
        substitute(folder / "launcher.py", rb'^PUBLIC_KEY = ""$', b'PUBLIC_KEY = "' + public_hex(key).encode() + b'"')
    elif public_hex(key) != trusted:
        raise SignError("This is not the key that installed computers trust (PUBLIC_KEY in launcher.py).")

    script, signature_file = folder / "script.py", folder / "script.py.sig"
    last = json.loads(signature_file.read_text()) if signature_file.exists() else {}
    source = read(script)
    version = launcher.version_of(source)
    if version is None:
        raise SignError("script.py needs exactly one line like: VERSION = 1")
    compile(source, "script.py", "exec")
    if last and hashlib.sha256(source).hexdigest() != last["sha256"] and version <= last["version"]:
        version = last["version"] + 1
        substitute(script, rb"^VERSION = \d+$", b"VERSION = %d" % version)
        source = read(script)
    digest = hashlib.sha256(source).hexdigest()
    signature = base64.b64encode(key.sign(launcher.SIGNED_PREFIX + source)).decode()
    signature_file.write_text(json.dumps({"version": version, "sha256": digest, "signature": signature}, indent=2) + "\n", newline="\n")
    for name in PINNED_IN:
        substitute(folder / name, rb'^SCRIPT_SHA256( ?= ?)"[0-9a-f]{64}"$', rb'SCRIPT_SHA256\g<1>"' + digest.encode() + b'"')
        substitute(folder / name, rb'^LAUNCHER_SHA256( ?= ?)"[0-9a-f]{64}"$',
                   rb'LAUNCHER_SHA256\g<1>"' + hashlib.sha256(read(folder / "launcher.py")).hexdigest().encode() + b'"')
    return version


if __name__ == "__main__":
    try:
        signed = sign()
    except SignError as e:
        sys.exit(f"[ERROR] {e}")
    print(f"\nSigned agent version {signed}. Now commit, push and deploy; computers pick it up within about an hour.")
    print(f"Keep a backup of {KEY_FILE} and its passphrase somewhere safe, not in this project.")
