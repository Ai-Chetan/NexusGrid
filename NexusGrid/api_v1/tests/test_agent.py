"""Monitoring agent: the files that are copied to lab machines."""
import ast
import builtins
import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from django.conf import settings
from django.test import SimpleTestCase

AGENT_DIR = Path(settings.BASE_DIR) / 'monitoring'


class AgentFileTests(SimpleTestCase):
    def test_installers_pin_the_current_script(self):
        digest = hashlib.sha256((AGENT_DIR / 'script.py').read_bytes().replace(b'\r\n', b'\n')).hexdigest()
        for name in ('install_monitoring.bat', 'install_monitoring.sh'):
            pins = re.findall(r'\b[0-9a-f]{64}\b', (AGENT_DIR / name).read_text(encoding='utf-8'))
            self.assertEqual(pins, [digest], f'{name}: update the pinned SHA-256 of script.py')

    def test_script_uses_no_undefined_names(self):
        tree = ast.parse((AGENT_DIR / 'script.py').read_text(encoding='utf-8'))
        defined = set(dir(builtins)) | {'__file__'}
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.ClassDef)):
                defined.add(node.name)
            elif isinstance(node, ast.arg):
                defined.add(node.arg)
            elif isinstance(node, ast.ExceptHandler) and node.name:
                defined.add(node.name)
            elif isinstance(node, (ast.Import, ast.ImportFrom)):
                defined.update((a.asname or a.name).split('.')[0] for a in node.names)
            elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
                defined.add(node.id)
        used = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load)}
        self.assertEqual(used - defined, set())


class AgentRunTests(SimpleTestCase):
    """Runs a copy of script.py against a throwaway local server."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.script = shutil.copy(AGENT_DIR / 'script.py', self.dir)
        self.tokens = tokens = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                tokens.append(self.headers.get('X-Agent-Token'))
                self.send_response(200 if tokens[-1] == 'good' else 401)
                self.end_headers()

            def log_message(self, *args):
                pass

        self.server = HTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def run_agent(self, *args, token='good', timeout=60):
        # Configured only through the installer's file, as on a lab machine.
        url = f'http://127.0.0.1:{self.server.server_port}'
        Path(self.dir, 'nexusgrid_config.bat').write_text(
            f'set "NEXUSGRID_BASE_URL={url}"\nset "NEXUSGRID_AGENT_TOKEN={token}"\n')
        env = {k: v for k, v in os.environ.items() if not k.startswith('NEXUSGRID_')}
        return subprocess.run([sys.executable, self.script, *args], env=env, capture_output=True, timeout=timeout)

    def test_reports_with_the_token_from_the_config_file(self):
        self.assertEqual(self.run_agent('--once').returncode, 0)
        self.assertEqual(self.tokens, ['good'])

    def test_rejected_report_is_a_failure(self):
        self.assertEqual(self.run_agent('--once', token='bad').returncode, 1)

    def test_second_loop_exits_without_reporting(self):
        with open(Path(self.dir, 'agent.lock'), 'a+') as lock:
            if os.name == 'nt':
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertEqual(self.run_agent().returncode, 0)
        self.assertEqual(self.tokens, [])
