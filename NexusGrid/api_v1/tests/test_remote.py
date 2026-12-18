"""Per-machine tokens, sign-in/app history and remote actions."""
from datetime import timedelta

from django.core.management import call_command
from django.utils import timezone
from rest_framework.test import APIClient

from monitoring import activity
from monitoring.models import AgentCredential, MachineActivity, RemoteCommand, SystemCurrent
from system_layout.models import MonitoringConfig

from .base import ScopedFixture

SHARED = 'test-agent-token'


class AgentFixture(ScopedFixture):
    def post(self, url, body, token):
        return APIClient().post(url, body, format='json', HTTP_X_AGENT_TOKEN=token)

    def enroll(self, host):
        resp = self.post('/api/agent/enroll/', {'hostname': host}, SHARED)
        self.assertEqual(resp.status_code, 201, resp.content)
        return resp.json()['token']

    def configure(self, **values):
        config = MonitoringConfig.get_config()
        for k, v in values.items():
            setattr(config, k, v)
        config.save()


class EnrolmentTests(AgentFixture):
    def test_token_is_hashed_and_issued_once(self):
        token = self.enroll('PC-A1')
        self.assertNotIn(token, AgentCredential.objects.values_list('token_hash', flat=True))
        self.assertEqual(self.post('/api/agent/enroll/', {'hostname': 'pc-a1'}, SHARED).status_code, 409)
        self.assertEqual(self.post('/api/agent/enroll/', {'hostname': 'PC-B1'}, 'wrong').status_code, 401)
        self.assertEqual(self.post('/api/agent/enroll/', {'hostname': 'PC-B1'}, token).status_code, 401)

    def test_a_machine_speaks_only_for_itself(self):
        token = self.enroll('PC-A1')
        for url in ('/api/ingest/', '/api/offline/'):
            with self.subTest(url=url):
                self.assertEqual(self.post(url, {'hostname': 'PC-A1'}, token).status_code, 200)
                self.assertEqual(self.post(url, {'hostname': 'PC-B1'}, token).status_code, 403)
                self.assertEqual(self.post(url, {'hostname': 'PC-A1'}, SHARED).status_code, 403)   # enrolled: own token only
                self.assertEqual(self.post(url, {'hostname': 'PC-B1'}, SHARED).status_code, 200)   # not enrolled yet

    def test_only_an_admin_resets(self):
        token = self.enroll('PC-A1')
        body = {'item_id': self.pc_a1.id}
        self.assertEqual(self.client_for(self.asst).post('/api/v1/monitoring/agent-reset/', body, format='json').status_code, 403)
        self.assertEqual(self.client_for(self.admin).post('/api/v1/monitoring/agent-reset/', body, format='json').data, {'reset': True})
        self.assertEqual(self.post('/api/ingest/', {'hostname': 'PC-A1'}, token).status_code, 401)
        self.enroll('PC-A1')


class ActivityTests(AgentFixture):
    REPORT = {'logins': [{'user': 'student1', 'seconds': 600}], 'apps': [{'user': 'student1', 'app': 'chrome', 'seconds': 300}]}

    def open_rows(self):
        return set(MachineActivity.objects.filter(ended_at=None).values_list('kind', 'username', 'app_name'))

    def test_recorded_only_when_switched_on_and_enrolled(self):
        token = self.enroll('PC-A1')
        resp = self.post('/api/ingest/', {'hostname': 'PC-A1', 'activity': self.REPORT}, token)
        self.assertEqual(resp.json()['settings'], {'track_activity': False, 'remote_actions': False})
        self.assertFalse(MachineActivity.objects.exists())
        self.configure(track_activity=True)
        self.post('/api/ingest/', {'hostname': 'PC-B1', 'activity': self.REPORT}, SHARED)
        self.assertFalse(MachineActivity.objects.exists())
        self.assertTrue(self.post('/api/ingest/', {'hostname': 'PC-A1', 'activity': self.REPORT}, token).json()['settings']['track_activity'])
        self.assertEqual(self.open_rows(), {('login', 'student1', ''), ('app', 'student1', 'chrome')})
        self.post('/api/offline/', {'hostname': 'PC-A1'}, token)
        self.assertEqual(self.open_rows(), set())

    def test_rows_extend_end_and_restart(self):
        t0 = timezone.now() - timedelta(minutes=10)
        app = lambda seconds: {'apps': [{'user': 'u', 'app': 'code', 'seconds': seconds}]}  # noqa: E731
        activity.record('pc-a1', app(60), t0)
        activity.record('pc-a1', app(120), t0 + timedelta(minutes=1))
        row = MachineActivity.objects.get()
        self.assertEqual((row.started_at, row.last_seen_at, row.ended_at), (t0 - timedelta(minutes=1), t0 + timedelta(minutes=1), None))
        activity.record('pc-a1', app(10), t0 + timedelta(minutes=2))        # closed and opened again
        self.assertEqual(MachineActivity.objects.count(), 2)
        activity.record('pc-a1', {'apps': []}, t0 + timedelta(minutes=3))
        self.assertEqual(list(MachineActivity.objects.values_list('ended_at', flat=True)),
                         [t0 + timedelta(minutes=2), t0 + timedelta(minutes=1)])

    def test_bad_input_is_ignored(self):
        for report in (None, [], {'logins': 'x', 'apps': [1, {'user': 'u'}, {'user': 'u', 'app': 'a', 'seconds': 'nan'},
                                                           {'user': 'u', 'app': 'a', 'seconds': []}]}):
            activity.record('pc-a1', report)
        self.assertFalse(MachineActivity.objects.exists())

    def test_silent_machine_shows_as_ended(self):
        seen = timezone.now() - timedelta(hours=1)
        activity.record('pc-a1', self.REPORT, seen)
        url = f'/api/v1/monitoring/activity/?item_id={self.pc_a1.id}&kind=app'
        row = self.client_for(self.asst).get(url).data['results'][0]
        self.assertEqual((row['app_name'], row['ended_at']), ('chrome', seen))
        self.assertEqual(self.client_for(self.inc).get(url).status_code, 403)
        self.assertEqual(self.client_for(self.asst_b).get(url).status_code, 404)

    def test_old_history_is_deleted(self):
        self.configure(activity_retention_days=7)
        activity.record('pc-a1', self.REPORT, timezone.now() - timedelta(days=8))
        activity.record('pc-b1', self.REPORT, timezone.now() - timedelta(days=6))
        call_command('cleanup_old_logs', verbosity=0, stdout=open('/dev/null' if __import__('os').name != 'nt' else 'nul', 'w'))
        self.assertEqual(set(MachineActivity.objects.values_list('hostname_key', flat=True)), {'pc-b1'})


class RemoteActionTests(AgentFixture):
    URL = '/api/v1/remote-actions/'

    def setUp(self):
        super().setUp()
        self.configure(remote_actions_enabled=True)
        self.token = self.enroll('PC-A1')
        self.asst.can_run_actions = True
        self.asst.save()

    def run_action(self, user, **body):
        return self.client_for(user).post(self.URL, {'action': 'restart', 'system_ids': [self.sys_a1.id], **body}, format='json')

    def collect(self, token=None):
        return self.post('/api/agent/commands/', {}, token or self.token).json().get('commands')

    def test_who_may_run_them(self):
        for user, code in ((self.admin, 201), (self.asst, 201), (self.asst_b, 403), (self.inc, 403), (self.noroles, 403)):
            with self.subTest(user=user.username):
                self.assertEqual(self.run_action(user).status_code, code)
        self.configure(remote_actions_enabled=False)
        self.assertEqual(self.run_action(self.admin).status_code, 403)
        self.assertEqual(self.collect(), [])       # queued ones are held back too

    def test_out_of_scope_machines_are_not_found(self):
        self.enroll('PC-B1')
        self.assertEqual(self.run_action(self.asst, system_ids=[self.sys_a1.id, self.sys_b1.id]).status_code, 404)
        resp = self.client_for(self.asst).post(self.URL, {'action': 'lock', 'lab_id': self.lab_b1.id}, format='json')
        self.assertEqual(resp.status_code, 404)
        self.assertFalse(RemoteCommand.objects.exists())

    def test_only_listed_actions(self):
        self.assertEqual(self.run_action(self.admin, action='run', message='whoami').status_code, 400)
        self.assertEqual(self.run_action(self.admin, action='message', message='  \n ').status_code, 400)
        self.assertEqual(self.run_action(self.admin, lab_id=self.lab_a1.id).status_code, 400)

    def test_delivered_once_to_the_right_machine_and_logged(self):
        self.run_action(self.asst, action='message', message='Save\x07 your\nwork')
        other = self.enroll('PC-B1')
        self.assertEqual(self.collect(other), [])
        [command] = self.collect()
        self.assertEqual((command['action'], command['message'], command['from']), ('message', 'Save your work', 'asst_a'))
        self.assertEqual(self.collect(), [])
        result = f"/api/agent/commands/{command['id']}/result/"
        self.assertEqual(self.post(result, {'ok': True}, other).status_code, 404)
        self.assertEqual(self.post(result, {'ok': True, 'detail': 'Shown to 1'}, self.token).status_code, 200)
        self.assertEqual(self.post(result, {'ok': False}, self.token).status_code, 404)
        log = self.client_for(self.asst).get(self.URL).data['results']
        self.assertEqual([(r['hostname'], r['requested_by_name'], r['status'], r['detail']) for r in log], [('PC-A1', 'asst_a', 'done', 'Shown to 1')])
        self.assertEqual(self.client_for(self.asst_b).get(self.URL).data['count'], 0)
        self.assertEqual(self.client_for(self.inc).get(self.URL).status_code, 403)

    def test_shared_token_cannot_collect(self):
        self.assertEqual(self.post('/api/agent/commands/', {}, SHARED).status_code, 403)
        self.assertEqual(self.post('/api/agent/commands/', {}, 'wrong').status_code, 401)

    def test_late_actions_never_run(self):
        self.run_action(self.admin)
        RemoteCommand.objects.update(expires_at=timezone.now())
        self.assertEqual(self.collect(), [])
        self.assertEqual(self.client_for(self.admin).get(self.URL).data['results'][0]['status'], 'expired')

    def test_machines_that_cannot_answer_are_skipped(self):
        self.assertEqual(self.run_action(self.admin, system_ids=[self.sys_b1.id]).status_code, 400)     # not enrolled
        resp = self.run_action(self.admin, system_ids=[self.sys_a1.id, self.sys_b1.id])
        self.assertEqual((resp.data['queued'], [s['hostname'] for s in resp.data['skipped']]), (1, ['PC-B1']))
        SystemCurrent.objects.filter(hostname='PC-A1').update(last_seen_at=timezone.now() - timedelta(hours=1))
        self.assertEqual(self.run_action(self.admin).status_code, 400)

    def test_permission_is_for_assistants_only_and_lost_with_the_role(self):
        c = self.client_for(self.admin)
        self.assertEqual(c.patch(f'/api/v1/users/{self.inc.id}/', {'can_run_actions': True}, format='json').status_code, 400)
        self.assertTrue(c.patch(f'/api/v1/users/{self.asst_b.id}/', {'can_run_actions': True}, format='json').data['can_run_actions'])
        self.assertFalse(c.patch(f'/api/v1/users/{self.asst_b.id}/', {'role': 'Lab Incharge'}, format='json').data['can_run_actions'])
