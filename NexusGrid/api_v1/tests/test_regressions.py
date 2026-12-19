"""Regression tests for earlier audit findings, plus the Students migration."""
import re

from django.core import mail
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from login_manager.models import User
from monitoring.models import SystemInfo

from .base import TEST_SETTINGS, ScopedFixture


class AuditRegressionTests(ScopedFixture):
    # ── SEC-005 / BUG-001: lab scope + state machine ─────────────────────────
    def test_cross_lab_fault_patch_forbidden(self):
        resp = self.client_for(self.asst).patch(
            f'/api/v1/faults/{self.fault_b1.fault_id}/', {'status': 'resolved', 'resolution_summary': 'x'}, format='json',
        )
        self.assertEqual(resp.status_code, 404)
        self.fault_b1.refresh_from_db()
        self.assertEqual(self.fault_b1.status, 'unaddressed')

    def test_same_lab_resolve_then_reopen_clears_resolver(self):
        c = self.client_for(self.asst)
        url = f'/api/v1/faults/{self.fault_a1.fault_id}/'
        self.assertEqual(c.patch(url, {'status': 'resolved', 'resolution_summary': 'fixed'}, format='json').status_code, 200)
        self.fault_a1.refresh_from_db()
        self.assertIsNotNone(self.fault_a1.resolved_by_id)
        self.assertEqual(c.patch(url, {'status': 'unaddressed'}, format='json').status_code, 200)
        self.fault_a1.refresh_from_db()
        self.assertIsNone(self.fault_a1.resolved_by_id)
        self.assertIsNone(self.fault_a1.resolved_at)
        self.assertEqual(self.fault_a1.resolution_summary, '')

    def test_illegal_fault_transition_rejected(self):
        self.fault_a1.status = 'ignored'
        self.fault_a1.save(update_fields=['status'])
        resp = self.client_for(self.asst).patch(f'/api/v1/faults/{self.fault_a1.fault_id}/', {'status': 'resolved'}, format='json')
        self.assertEqual(resp.status_code, 400)

    def test_invalid_system_id_is_400_not_500(self):
        resp = self.client_for(self.asst).post(
            '/api/v1/faults/', {'system_id': 99999, 'fault_type': 'Hardware', 'description': 'x' * 12}, format='json',
        )
        self.assertEqual(resp.status_code, 400)

    # ── SEC-006: OTP hardening (forgot password) ─────────────────────────────
    def test_forgot_password_otp_locks_out_across_rerequests(self):
        c = APIClient()
        self.assertEqual(c.post('/api/v1/auth/forgot-password/', {'email': self.asst.email}, format='json').status_code, 200)
        for _ in range(5):
            r = c.post('/api/v1/auth/forgot-password-verify/',
                       {'otp': '000000', 'new_password': 'NewPass123!', 'confirm_password': 'NewPass123!'}, format='json')
            self.assertEqual(r.status_code, 400)
        code = re.search(r'\b(\d{6})\b', mail.outbox[-1].body).group(1)
        r = c.post('/api/v1/auth/forgot-password-verify/',
                   {'otp': code, 'new_password': 'NewPass123!', 'confirm_password': 'NewPass123!'}, format='json')
        self.assertEqual(r.status_code, 429)

    def test_no_roles_account_can_sign_in_and_reset_password(self):
        c = APIClient()
        resp = c.post('/api/v1/auth/login/', {'username': self.noroles.username, 'password': 'ProbePass123!'}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data['user']['role'], 'No Roles')
        self.assertEqual(resp.data['labs'], [])
        self.assertEqual(c.post('/api/v1/auth/forgot-password/', {'email': self.noroles.email}, format='json').status_code, 200)

    def test_login_returns_assigned_labs_for_landing(self):
        resp = APIClient().post('/api/v1/auth/login/', {'username': 'asst_a', 'password': 'ProbePass123!'}, format='json')
        self.assertEqual(resp.data['labs'], [{'id': self.lab_a1.id, 'name': 'LabA1', 'room_id': self.room_a1.id}])

    # ── SEC-001 / DOS-001: agent trust (ingest protocol unchanged) ───────────
    def test_ingest_requires_agent_token(self):
        c = APIClient()
        payload = {'hostname': 'PC-B1', 'cpu_usage': 1.0}
        before = SystemInfo.objects.filter(hostname='PC-B1').count()
        self.assertEqual(c.post('/api/ingest/', payload, format='json').status_code, 401)
        self.assertEqual(SystemInfo.objects.filter(hostname='PC-B1').count(), before)
        self.assertEqual(c.post('/api/ingest/', payload, format='json', HTTP_X_AGENT_TOKEN='test-agent-token').status_code, 200)
        self.assertEqual(SystemInfo.objects.filter(hostname='PC-B1').count(), before + 1)

    def test_offline_hook_still_accepts_agent_token(self):
        resp = APIClient().post('/api/offline/', {'hostname': 'PC-B1'}, format='json', HTTP_X_AGENT_TOKEN='test-agent-token')
        self.assertEqual(resp.status_code, 200)

    def test_ingest_oversized_payload_rejected(self):
        payload = {'hostname': 'PC-B1', 'top_processes': ['x' * 1000] * 5000}
        resp = APIClient().post('/api/ingest/', payload, format='json', HTTP_X_AGENT_TOKEN='test-agent-token')
        self.assertEqual(resp.status_code, 413)

    def test_agent_downloads_require_auth(self):
        self.assertEqual(APIClient().get('/api/agent/script.py?format=raw').status_code, 401)
        self.assertEqual(APIClient().get('/api/agent/script.py?format=raw', HTTP_X_AGENT_TOKEN='test-agent-token').status_code, 200)

    # ── SEC-011: account deletion re-auth ────────────────────────────────────
    def test_delete_account_requires_password(self):
        c = self.client_for(self.noroles)
        self.assertEqual(c.delete('/api/v1/profile/delete/').status_code, 400)
        self.assertTrue(User.objects.filter(pk=self.noroles.pk).exists())
        self.assertEqual(c.delete('/api/v1/profile/delete/', {'password': 'ProbePass123!'}, format='json').status_code, 200)
        self.assertFalse(User.objects.filter(pk=self.noroles.pk).exists())

    # ── BUG-005: assignment date validation ──────────────────────────────────
    def test_assignment_end_before_start_rejected(self):
        resp = self.client_for(self.admin).post('/api/v1/privileges/assignments/', {
            'lab': self.lab_a2.id, 'user': self.asst_b.id, 'role_type': 'assistant',
            'start_date': '2026-02-01', 'end_date': '2026-01-01',
        }, format='json')
        self.assertEqual(resp.status_code, 400)


@override_settings(**TEST_SETTINGS)
class ContactFormTests(TestCase):
    def test_contact_disabled_by_default(self):
        resp = APIClient().post('/api/v1/contact/', {'name': 'A', 'email': 'a@example.test', 'subject': 'Hi', 'message': 'Hello'}, format='json')
        self.assertEqual(resp.status_code, 503)

    @override_settings(CONTACT_FORM_ENABLED=True, ADMINS=[('Admin', 'admin@example.test')])
    def test_contact_sends_mail_when_enabled(self):
        resp = APIClient().post('/api/v1/contact/', {'name': 'A', 'email': 'a@example.test', 'subject': 'demo', 'message': 'Hello'}, format='json')
        self.assertEqual(resp.status_code, 201)
        self.assertGreaterEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[-1].reply_to, ['a@example.test'])

    @override_settings(CONTACT_FORM_ENABLED=True, ADMINS=[('Admin', 'admin@example.test')])
    def test_contact_topic_is_optional_and_errors_name_the_field(self):
        ok = APIClient().post('/api/v1/contact/', {'name': 'A', 'email': 'a@example.test', 'subject': '', 'message': 'Hello'}, format='json')
        self.assertEqual(ok.status_code, 201)
        bad = APIClient().post('/api/v1/contact/', {'name': 'A', 'email': 'not-an-email', 'subject': 'Hi', 'message': ''}, format='json')
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(set(bad.data), {'email', 'subject', 'message'})


class StudentsMigrationTests(TransactionTestCase):
    """login_manager.0003 turns Students into No Roles and keeps their records."""

    def targets(self, login_manager_migration):
        leaves = MigrationExecutor(connection).loader.graph.leaf_nodes()
        return [n for n in leaves if n[0] != 'login_manager'] + [('login_manager', login_manager_migration)]

    def test_students_become_no_roles_and_keep_their_reports(self):
        before, after = self.targets('0002_delete_otplog'), self.targets('0003_remove_students_role')
        executor = MigrationExecutor(connection)
        executor.migrate(before)
        apps = executor.loader.project_state(before).apps
        User = apps.get_model('login_manager', 'User')
        LayoutItem = apps.get_model('system_layout', 'LayoutItem')
        System = apps.get_model('system_layout', 'System')
        FaultReport = apps.get_model('faults', 'FaultReport')
        ResourceRequest = apps.get_model('resources', 'ResourceRequest')

        student = User.objects.create(username='stu', email='stu@example.test', role='Students')
        other = User.objects.create(username='inc', email='inc@example.test', role='Lab Incharge')
        item = LayoutItem.objects.create(name='PC', item_type='computer')
        system = System.objects.create(layout_item=item, host_name='PC')
        FaultReport.objects.create(system_name=system, reported_by=student, fault_type='Hardware', description='d')
        ResourceRequest.objects.create(system_name=system, requested_by=student, resource_name='r', description='d')

        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate(after)
        apps = executor.loader.project_state(after).apps
        User = apps.get_model('login_manager', 'User')
        FaultReport = apps.get_model('faults', 'FaultReport')
        ResourceRequest = apps.get_model('resources', 'ResourceRequest')
        self.assertEqual(User.objects.get(pk=student.pk).role, 'No Roles')
        self.assertEqual(User.objects.get(pk=other.pk).role, 'Lab Incharge')
        self.assertEqual(FaultReport.objects.filter(reported_by_id=student.pk).count(), 1)
        self.assertEqual(ResourceRequest.objects.filter(requested_by_id=student.pk).count(), 1)

        # Leave the database fully migrated for the rest of the suite.
        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate(executor.loader.graph.leaf_nodes())
