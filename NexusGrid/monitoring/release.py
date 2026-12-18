"""The signed agent version this server offers to lab computers.

The server only passes it on. Each computer checks the signature itself, so
control of the server is not enough to change what runs on them.
"""
import hashlib
import json
import logging
from pathlib import Path

logger = logging.getLogger(__name__)
FOLDER = Path(__file__).resolve().parent


def current():
    """{'version', 'script', 'signature'}, or None if script.py is not signed as it stands."""
    try:
        source = (FOLDER / 'script.py').read_bytes().replace(b'\r\n', b'\n')
        signed = json.loads((FOLDER / 'script.py.sig').read_text(encoding='utf-8'))
        if hashlib.sha256(source).hexdigest() != signed['sha256']:
            logger.error('agent.update.unsigned: script.py changed after it was signed; run sign_agent.py')
            return None
        return {'version': signed['version'], 'script': source.decode(), 'signature': signed['signature']}
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError):
        logger.exception('agent.update.unreadable')
        return None


def state(credential, latest):
    """How one computer's agent stands against the latest version, for display."""
    if credential is None:
        return None
    if credential.agent_version is None:
        return 'unknown'
    if latest is None or credential.agent_version >= latest:
        return 'current'
    return 'failed' if credential.failed_version == latest else 'waiting'
