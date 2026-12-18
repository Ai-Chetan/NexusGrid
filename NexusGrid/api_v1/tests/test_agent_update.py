"""Signed agent updates: signing, offering, installing and going back."""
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
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from django.conf import settings
from django.test import SimpleTestCase

from monitoring import launcher, release, sign_agent
from monitoring.models import AgentCredential

from .test_remote import SHARED, AgentFixture

AGENT_DIR = Path(settings.BASE_DIR) / 'monitoring'
PASSPHRASE = 'a long test passphrase'


class SignedFolder(SimpleTestCase):
    """A copy of the agent's files, signed with a throwaway key."""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.source = self.root / 'source'
        self.source.mkdir()
        for name in ('script.py', 'launcher.py', 'install_windows.py', 'install_monitoring.sh'):
            shutil.copy(AGENT_DIR / name, self.source)
        # Start without a key, whether or not the real one exists yet.
        self.change(r'^PUBLIC_KEY = .*$', 'PUBLIC_KEY = ""', 'launcher.py')
        self.change(r'^VERSION = \d+$', 'VERSION = 1')
        self.key = self.root / 'key.pem'
        self.sign()

    def change(self, pattern, replacement, name='script.py'):
        path = self.source / name
        text, count = re.subn(pattern, lambda m: replacement, path.read_bytes().decode().replace('\r\n', '\n'), flags=re.M)
        self.assertEqual(count, 1)
        path.write_bytes(text.encode())

    def sign(self, passphrase=PASSPHRASE):
        with mock.patch('getpass.getpass', return_value=passphrase), mock.patch('builtins.print'):
            return sign_agent.sign(self.source, self.key)

    def offer(self):
        with mock.patch.object(release, 'FOLDER', self.source):
            return release.current()

    @property
    def public_key(self):
        return re.search(r'^PUBLIC_KEY = "(.+)"$', (self.source / 'launcher.py').read_text(encoding='utf-8'), re.M).group(1)


class SigningTests(SignedFolder):
    def valid(self, offer):
        with mock.patch.object(launcher, 'PUBLIC_KEY', self.public_key):
            return launcher.is_signed(offer['script'].encode(), offer['signature'])

    def test_signs_and_raises_the_version_only_when_the_script_changed(self):
        self.assertTrue(self.valid(self.offer()))
        self.assertEqual(self.sign(), 1)
        self.change(r'^REPORT_INTERVAL = 60$', 'REPORT_INTERVAL = 61')
        self.assertIsNone(self.offer())                  # changed but not signed: never offered
        self.assertEqual(self.sign(), 2)
        offer = self.offer()
        self.assertEqual((offer['version'], launcher.version_of(offer['script'].encode())), (2, 2))
        self.assertTrue(self.valid(offer))
        self.assertFalse(self.valid({**offer, 'script': offer['script'] + '#'}))
        self.assertFalse(self.valid({**offer, 'signature': None}))
        self.assertNotIn(b'PRIVATE', (self.source / 'launcher.py').read_bytes())
        self.assertIn(b'ENCRYPTED', self.key.read_bytes())

    def test_refuses_a_wrong_passphrase_a_missing_key_and_another_key(self):
        with self.assertRaisesMessage(sign_agent.SignError, 'Wrong passphrase'):
            self.sign('not the passphrase')
        self.key.unlink()
        with self.assertRaisesMessage(sign_agent.SignError, 'missing'):
            self.sign()
        self.assertFalse(self.key.exists())
        with mock.patch('getpass.getpass', return_value=PASSPHRASE), mock.patch('builtins.print'):
            sign_agent.create_key(self.key)
        with self.assertRaisesMessage(sign_agent.SignError, 'not the key'):
            self.sign()


class RepositoryTests(SimpleTestCase):
    @unittest.skipUnless(launcher.PUBLIC_KEY, 'no signing key yet: run monitoring/sign_agent.py')
    def test_the_committed_agent_is_signed(self):
        offer = release.current()
        self.assertIsNotNone(offer, 'script.py changed: run monitoring/sign_agent.py')
        self.assertTrue(launcher.is_signed(offer['script'].encode(), offer['signature']))
        self.assertEqual(launcher.version_of(offer['script'].encode()), offer['version'])


class OfferTests(AgentFixture):
    LATEST = {'version': 3, 'script': 'x', 'signature': 's'}

    def ask(self, token, **body):
        with mock.patch.object(release, 'current', return_value=self.LATEST):
            return self.post('/api/agent/update/', body, token)

    def test_offers_only_newer_versions_to_enrolled_machines(self):
        token = self.enroll('PC-A1')
        self.assertEqual(self.ask(SHARED, version=1).status_code, 403)
        self.assertEqual(self.ask('wrong', version=1).status_code, 401)
        self.assertEqual(self.ask(token, version='1').status_code, 400)
        self.assertEqual(self.ask(token, version=1).json()['update'], self.LATEST)
        self.assertIsNone(self.ask(token, version=3).json()['update'])
        self.assertIsNone(self.ask(token, version=2, failed=3).json()['update'])
        agent = AgentCredential.objects.get()
        self.assertEqual((agent.agent_version, agent.failed_version), (2, 3))
        self.assertEqual(release.state(agent, 3), 'failed')
        self.assertEqual(release.state(agent, 4), 'waiting')
        self.assertEqual(release.state(agent, 2), 'current')

    def test_admin_sees_the_state_of_each_machine(self):
        token = self.enroll('PC-A1')
        self.post('/api/ingest/', {'hostname': 'PC-A1'}, token)
        self.ask(token, version=2)
        with mock.patch.object(release, 'current', return_value=self.LATEST):
            rows = self.client_for(self.admin).get('/api/v1/monitoring/').json()['machines']
        self.assertEqual([r['agent_state'] for r in rows if r['hostname'] == 'PC-A1'], ['waiting'])


class UpdateRunTests(SignedFolder):
    """The real launcher and agent, as processes, against a throwaway local server."""

    def setUp(self):
        super().setUp()
        test = self
        self.offered, self.asked, self.reports_work = None, [], lambda body: True

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                code, reply = 200, {'settings': {}}
                if self.path == '/api/agent/update/':
                    test.asked.append((body['version'], body['failed']))
                    reply = {'update': test.offered}
                self.send_response(code)
                self.end_headers()
                self.wfile.write(json.dumps(reply).encode())

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.pc = self.root / 'pc'
        self.pc.mkdir()
        shutil.copy(self.source / 'script.py', self.pc)
        fast = (self.source / 'launcher.py').read_text(encoding='utf-8')
        for old, new in (('CHECK_INTERVAL = 3600', 'CHECK_INTERVAL = 1'), ('RESTART_DELAY = 20', 'RESTART_DELAY = 0'), ('random.uniform(5, 60)', '0')):
            self.assertIn(old, fast)
            fast = fast.replace(old, new)
        (self.pc / 'launcher.py').write_text(fast, encoding='utf-8')
        (self.pc / 'agent.json').write_text(json.dumps({'base_url': f'http://127.0.0.1:{server.server_port}', 'token': 'own', 'hostname': 'x'}))

    def launch(self):
        process = subprocess.Popen([sys.executable, '-I', str(self.pc / 'launcher.py')], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def end():
            process.kill()
            process.wait()
            time.sleep(1.5)          # the agent notices and stops too
        self.addCleanup(end)
        return process

    def wait_for(self, condition, seconds=60):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if condition():
                return
            time.sleep(0.2)
        self.fail(self.log())

    def log(self):
        path = self.pc / 'agent.log'
        return path.read_text(encoding='utf-8') if path.exists() else ''

    def test_good_update_is_kept_and_a_broken_one_undone(self):
        self.launch()
        self.wait_for(lambda: (1, 0) in self.asked)
        self.change(r'^REPORT_INTERVAL = 60$', 'REPORT_INTERVAL = 61')
        self.sign()
        good = self.offer()
        self.offered = {**good, 'script': good['script'].replace('REPORT_INTERVAL = 61', 'REPORT_INTERVAL = 62')}
        self.wait_for(lambda: 'signature is not valid' in self.log())
        self.assertEqual(launcher.version_of((self.pc / 'script.py').read_bytes()), 1)
        self.offered = good
        self.wait_for(lambda: (2, 0) in self.asked)
        self.assertEqual((self.pc / 'script.py').read_bytes(), good['script'].encode())

        self.change(r'^import psutil$', 'import psutil\nimport no_such_module')
        self.sign()
        self.offered = self.offer()
        self.wait_for(lambda: (2, 3) in self.asked)      # told the server it went back
        self.assertEqual((self.pc / 'script.py').read_bytes(), good['script'].encode())
        count = len(self.asked)
        self.wait_for(lambda: len(self.asked) > count + 2)
        self.assertEqual(self.asked[-1], (2, 3))         # and does not try it again

    def test_agent_stops_with_the_launcher(self):
        process = self.launch()
        self.wait_for(lambda: (self.pc / 'agent.healthy').exists())
        process.kill()
        process.wait()

        def free():
            with open(self.pc / 'agent.lock', 'a+') as lock:
                try:
                    if os.name == 'nt':
                        import msvcrt
                        lock.seek(0)
                        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                        lock.seek(0)
                        msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
                    else:
                        import fcntl
                        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    return True
                except OSError:
                    return False
        self.wait_for(free, 20)


class LauncherDecisionTests(SignedFolder):
    """The choices that would take minutes or a power cut to reach for real."""

    def setUp(self):
        super().setUp()
        for name, value in {'SCRIPT': 'script.py', 'PREVIOUS': 'script.prev.py', 'STATE_FILE': 'update.json', 'HEALTHY_FILE': 'agent.healthy',
                            'LOG_FILE': 'agent.log'}.items():
            patcher = mock.patch.object(launcher, name, str(self.root / value))
            patcher.start()
            self.addCleanup(patcher.stop)
        for target in (mock.patch('builtins.print'), mock.patch.object(launcher.subprocess, 'Popen')):
            target.start()
            self.addCleanup(target.stop)
        launcher.subprocess.Popen.return_value.poll.return_value = None

    def trying(self, starts=0):
        (self.root / 'script.py').write_bytes(b'VERSION = 2\n')
        (self.root / 'script.prev.py').write_bytes(b'VERSION = 1\n')
        (self.root / 'update.json').write_text(json.dumps({'trial': 2, 'starts': starts}))
        return launcher.Launcher()

    def installed(self):
        return launcher.version_of((self.root / 'script.py').read_bytes())

    def test_restarting_the_computer_during_a_trial_continues_it(self):
        with mock.patch.object(launcher, 'ask_server', return_value={}):
            first = self.trying()
            first.step()
            first.step()
        self.assertEqual((self.installed(), first.state), (2, {'trial': 2, 'starts': 1}))

    def test_silent_version_is_undone_only_if_the_server_can_be_reached(self):
        for answer, version in ((None, 2), ({}, 1)):
            trial = self.trying()
            trial.start()
            trial.deadline = 0
            with mock.patch.object(launcher, 'ask_server', return_value=answer):
                trial.judge()
            self.assertEqual(self.installed(), version)

    def test_older_version_is_never_installed_even_if_signed(self):
        old = self.offer()
        (self.root / 'script.py').write_bytes(b'VERSION = 5\n')
        with mock.patch.object(launcher, 'PUBLIC_KEY', self.public_key), mock.patch.object(launcher, 'ask_server', return_value={'update': old}):
            launcher.Launcher().update()
        self.assertEqual(self.installed(), 5)

    def test_interrupted_or_damaged_files_recover(self):
        self.trying()
        (self.root / 'script.py').write_bytes(b'VERSION = 1\n')      # power cut before the new file was in place
        self.assertEqual(launcher.Launcher().state, {})
        (self.root / 'script.py').write_bytes(b'\0\0\0')
        launcher.Launcher()
        self.assertEqual(self.installed(), 1)
