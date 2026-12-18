"""Monitoring agent: the files that are copied to lab machines."""
import ast
import builtins
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock
from xml.etree import ElementTree

from django.conf import settings
from django.test import SimpleTestCase

AGENT_DIR = Path(settings.BASE_DIR) / 'monitoring'


class AgentFileTests(SimpleTestCase):
    def test_installers_pin_the_current_files(self):
        digests = [hashlib.sha256((AGENT_DIR / name).read_bytes().replace(b'\r\n', b'\n')).hexdigest() for name in ('script.py', 'launcher.py')]
        for name in ('install_windows.py', 'install_monitoring.sh'):
            pins = re.findall(r'\b[0-9a-f]{64}\b', (AGENT_DIR / name).read_text(encoding='utf-8'))
            self.assertEqual(pins, digests, f'{name}: run monitoring/sign_agent.py')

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
        self.seen = seen = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                token = self.headers.get('X-Agent-Token')
                seen.append((self.path, token, body))
                if self.path == '/api/agent/enroll/':
                    code, reply = (201, {'token': 'own'}) if token == 'shared' else (401, {})
                else:
                    code, reply = (200 if token == 'own' else 401), {'settings': {}}
                self.send_response(code)
                self.end_headers()
                self.wfile.write(json.dumps(reply).encode())

            def log_message(self, *args):
                pass

        self.server = HTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f'http://127.0.0.1:{self.server.server_port}'

    def run_agent(self, *args, **env):
        clean = {k: v for k, v in os.environ.items() if not k.startswith('NEXUSGRID_')}
        return subprocess.run([sys.executable, self.script, *args], env={**clean, **env}, capture_output=True, timeout=60).returncode

    def enroll(self, token='shared'):
        return self.run_agent('--enroll', NEXUSGRID_BASE_URL=self.url, NEXUSGRID_AGENT_TOKEN=token)

    def test_enrols_then_reports_with_its_own_token(self):
        self.assertEqual(self.enroll(), 0)
        self.assertEqual(self.run_agent('--once'), 0)      # no environment: address and token come from agent.json
        path, token, body = self.seen[-1]
        self.assertEqual((path, token), ('/api/ingest/', 'own'))
        self.assertNotIn('activity', body)                 # never sent unless the server asks for it
        self.assertTrue(any(p['cpu_percent'] for p in body['top_processes']))

    def test_refusals_are_failures(self):
        self.assertEqual(self.enroll('wrong'), 1)
        self.assertFalse(Path(self.dir, 'agent.json').exists())
        self.assertEqual(self.run_agent('--once', NEXUSGRID_BASE_URL=self.url, NEXUSGRID_AGENT_TOKEN='shared'), 1)
        self.assertEqual(self.run_agent('--once'), 1)      # not enrolled

    def test_second_loop_exits_without_reporting(self):
        self.enroll()
        del self.seen[:]
        with open(Path(self.dir, 'agent.lock'), 'a+') as lock:
            if os.name == 'nt':
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertEqual(self.run_agent(), 0)
        self.assertEqual(self.seen, [])


class AgentActionTests(SimpleTestCase):
    """What the agent does with an action, with everything that touches the machine replaced."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        spec = importlib.util.spec_from_file_location('ng_agent', shutil.copy(AGENT_DIR / 'script.py', self.dir))
        self.agent = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.agent)
        self.calls = calls = []
        self.agent._sessions = lambda: [(1, 'student')]
        self.agent._show = lambda title, text, timeout=0: calls.append(('show', text)) or 1
        self.agent._power_now = lambda kind: calls.append(('power', kind))
        self.agent._log_off_all = lambda: calls.append(('logoff',))
        self.agent.send_offline_signal = lambda: calls.append(('offline',))
        self.agent.WARN_SECONDS = 0.2

    def give(self, *commands):
        results = []

        def post(path, body, **kwargs):
            reply = mock.Mock(status_code=200)
            if path == 'agent/commands/':
                reply.json = lambda: {'remote_actions': True, 'commands': [{'id': i, **c} for i, c in enumerate(commands)]}
            else:
                results.append((path, body))
            return reply
        with mock.patch.object(self.agent, '_post', post), mock.patch('builtins.print'):
            self.assertTrue(self.agent.check_for_actions())
        return results

    def test_restart_warns_first_and_only_one_runs_at_a_time(self):
        results = self.give({'action': 'restart', 'from': 'asst', 'message': 'Updates'}, {'action': 'shutdown', 'from': 'asst'})
        self.assertEqual([r[1]['ok'] for r in results], [True, False])
        self.assertEqual([c[0] for c in self.calls], ['show'])          # warned; nothing has happened yet
        self.assertIn('Updates', self.calls[0][1])
        self.agent._timer.join(5)
        self.assertEqual(self.calls[1:], [('offline',), ('power', 'restart')])

    def test_unknown_actions_are_refused(self):
        [(path, body)] = self.give({'action': 'run', 'message': 'whoami'})
        self.assertEqual((path, body['ok']), ('agent/commands/0/result/', False))
        self.assertEqual(self.calls, [])

    def test_actions_need_https_except_on_this_machine(self):
        for url, safe in (('https://x.example', True), ('http://127.0.0.1:8000', True), ('http://10.0.0.5:8000', False)):
            self.agent.BASE_URL = url
            self.assertEqual(self.agent._connection_is_safe(), safe, url)

    def test_temp_cleaning_keeps_new_files_and_never_follows_links(self):
        temp, outside = Path(self.dir, 'temp'), Path(self.dir, 'outside')
        (temp / 'olddir').mkdir(parents=True)
        outside.mkdir()
        for f in (temp / 'olddir' / 'a', temp / 'new', outside / 'keep'):
            f.write_text('x')
        link = temp / 'link'
        if os.name == 'nt':
            subprocess.run(['cmd', '/c', 'mklink', '/J', str(link), str(outside)], check=True, capture_output=True)
            self.addCleanup(os.rmdir, link)
        else:
            link.symlink_to(outside)
        old = time.time() - 3 * 86400
        for f in (temp / 'olddir' / 'a', temp / 'olddir', outside / 'keep', outside):
            os.utime(f, (old, old))
        self.assertEqual(self.agent.clear_old_files(str(temp)), (1, 1))
        self.assertEqual(sorted(p.name for p in temp.iterdir()), ['link', 'new'])
        self.assertTrue((outside / 'keep').exists())


@unittest.skipUnless(os.name == 'nt', 'Windows installer')
class WindowsInstallerTests(SimpleTestCase):
    def test_scheduled_tasks_run_as_system_from_program_files(self):
        spec = importlib.util.spec_from_file_location('ng_install', AGENT_DIR / 'install_windows.py')
        installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(installer)
        for xml in installer.tasks().values():
            root = ElementTree.fromstring(xml.split('?>', 1)[1])
            ns = {'t': 'http://schemas.microsoft.com/windows/2004/02/mit/task'}
            self.assertEqual(root.find('.//t:UserId', ns).text, 'S-1-5-18')
            self.assertTrue(root.find('.//t:Command', ns).text.startswith(os.environ['ProgramFiles']))
