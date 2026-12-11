"""Regression tests for the audit remediation findings."""
import re

from django.core import mail
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from faults.models import FaultReport
from login_manager.models import User
from monitoring.models import SystemInfo
from system_layout.models import Lab, LabAssignment, LayoutItem, System


@override_settings(
    EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend',
    NEXUSGRID_AGENT_TOKEN='test-agent-token',
    # CI runs with DEBUG=false, which would enable SECURE_SSL_REDIRECT and
    # 301-redirect every http test request before it reaches a view.
    SECURE_SSL_REDIRECT=False,
    SESSION_COOKIE_SECURE=False,
    CSRF_COOKIE_SECURE=False,
)
class AuditRegressionTests(TestCase):
    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_user('admin1', 'admin@example.test', 'ProbePass123!', role='Administrator')
        self.inc = User.objects.create_user('inc1', 'inc@example.test', 'ProbePass123!', role='Lab Incharge')
        self.asst_a = User.objects.create_user('asstA', 'a@example.test', 'ProbePass123!', role='Lab Assistant')
        self.asst_b = User.objects.create_user('asstB', 'b@example.test', 'ProbePass123!', role='Lab Assistant')
        self.student = User.objects.create_user('stu1', 'stu@example.test', 'ProbePass123!', role='Students')

        b = LayoutItem.objects.create(name='B1', item_type='building')
        f = LayoutItem.objects.create(name='F1', item_type='floor', parent=b)
        room_a = LayoutItem.objects.create(name='RA', item_type='room', parent=f)
        room_b = LayoutItem.objects.create(name='RB', item_type='room', parent=f)
        self.lab_a = Lab.objects.create(layout_item=room_a, lab_name='LabA')
        self.lab_b = Lab.objects.create(layout_item=room_b, lab_name='LabB')
        LabAssignment.objects.create(lab=self.lab_a, user=self.asst_a, role_type='assistant', assigned_by=self.admin)
        LabAssignment.objects.create(lab=self.lab_b, user=self.asst_b, role_type='assistant', assigned_by=self.admin)
        LabAssignment.objects.create(lab=self.lab_a, user=self.inc, role_type='incharge', assigned_by=self.admin)
        comp_a = LayoutItem.objects.create(name='PC-A1', item_type='computer', parent=room_a)
        self.comp_b = LayoutItem.objects.create(name='PC-B1', item_type='computer', parent=room_b)
        self.sys_a = System.objects.create(layout_item=comp_a, lab=self.lab_a, host_name='PC-A1', status='active')
        self.sys_b = System.objects.create(layout_item=self.comp_b, lab=self.lab_b, host_name='PC-B1', status='active')
        self.fault_b = FaultReport.objects.create(
            system_name=self.sys_b, reported_by=self.student,
            fault_type='Hardware', description='broken B', status='unaddressed',
        )
        self.fault_a = FaultReport.objects.create(
            system_name=self.sys_a, reported_by=self.student,
            fault_type='Hardware', description='broken A', status='unaddressed',
        )

    def client_for(self, user):
        c = APIClient()
        c.force_authenticate(user=user)
        return c

    # ── SEC-003/004: role gates ──────────────────────────────────────────────
    def test_student_cannot_list_users(self):
        self.assertEqual(self.client_for(self.student).get('/api/v1/users/').status_code, 403)
        self.assertEqual(self.client_for(self.admin).get('/api/v1/users/').status_code, 200)

    def test_reports_denied_for_student_and_incharge(self):
        self.assertEqual(self.client_for(self.student).get('/api/v1/reports/').status_code, 403)
        self.assertEqual(self.client_for(self.inc).get('/api/v1/reports/').status_code, 403)

    # ── SEC-005 / BUG-001: lab scope + state machine ─────────────────────────
    def test_cross_lab_fault_patch_forbidden(self):
        resp = self.client_for(self.asst_a).patch(
            f'/api/v1/faults/{self.fault_b.fault_id}/',
            {'status': 'resolved', 'resolution_summary': 'x'}, format='json',
        )
        self.assertEqual(resp.status_code, 403)
        self.fault_b.refresh_from_db()
        self.assertEqual(self.fault_b.status, 'unaddressed')

    def test_same_lab_resolve_then_reopen_clears_resolver(self):
        c = self.client_for(self.asst_a)
        resp = c.patch(f'/api/v1/faults/{self.fault_a.fault_id}/',
                       {'status': 'resolved', 'resolution_summary': 'fixed'}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.fault_a.refresh_from_db()
        self.assertIsNotNone(self.fault_a.resolved_by_id)
        resp = c.patch(f'/api/v1/faults/{self.fault_a.fault_id}/',
                       {'status': 'unaddressed'}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.fault_a.refresh_from_db()
        self.assertIsNone(self.fault_a.resolved_by_id)
        self.assertIsNone(self.fault_a.resolved_at)
        self.assertEqual(self.fault_a.resolution_summary, '')

    def test_illegal_fault_transition_rejected(self):
        self.fault_a.status = 'ignored'
        self.fault_a.save(update_fields=['status'])
        resp = self.client_for(self.asst_a).patch(
            f'/api/v1/faults/{self.fault_a.fault_id}/', {'status': 'resolved'}, format='json',
        )
        self.assertEqual(resp.status_code, 400)

    def test_invalid_system_id_is_400_not_500(self):
        resp = self.client_for(self.student).post(
            '/api/v1/faults/', {'system_id': 99999, 'fault_type': 'Hardware', 'description': 'x' * 12},
            format='json',
        )
        self.assertEqual(resp.status_code, 400)

    # ── SEC-006: OTP hardening ───────────────────────────────────────────────
    def test_register_requires_otp(self):
        resp = APIClient().post('/api/v1/auth/register/', {
            'username': 'bypass1', 'email': 'bypass1@example.test',
            'password': 'ProbePass123!', 'confirm_password': 'ProbePass123!',
        }, format='json')
        self.assertEqual(resp.status_code, 410)
        self.assertFalse(User.objects.filter(username='bypass1').exists())

    def test_otp_attempts_lock_out_across_rerequests(self):
        c = APIClient()
        resp = c.post('/api/v1/auth/signup-otp/', {
            'username': 'otpuser', 'email': 'otp@example.test',
            'password': 'ProbePass123!', 'confirm_password': 'ProbePass123!',
        }, format='json')
        self.assertEqual(resp.status_code, 200)
        for _ in range(5):
            r = c.post('/api/v1/auth/signup-verify/', {'otp': '000000'}, format='json')
            self.assertEqual(r.status_code, 400)
        # Re-request is cooldown-blocked and the counter is not reset.
        self.assertEqual(c.post('/api/v1/auth/signup-otp/', {
            'username': 'otpuser', 'email': 'otp@example.test',
            'password': 'ProbePass123!', 'confirm_password': 'ProbePass123!',
        }, format='json').status_code in (200, 429), True)
        code = re.search(r'\b(\d{6})\b', mail.outbox[-1].body).group(1)
        r = c.post('/api/v1/auth/signup-verify/', {'otp': code}, format='json')
        self.assertEqual(r.status_code, 429)

    # ── SEC-001 / DOS-001: agent trust ───────────────────────────────────────
    def test_ingest_requires_agent_token(self):
        c = APIClient()
        payload = {'hostname': 'PC-B1', 'cpu_usage': 1.0}
        self.assertEqual(c.post('/api/ingest/', payload, format='json').status_code, 401)
        self.assertFalse(SystemInfo.objects.filter(hostname='PC-B1').exists())
        self.assertEqual(
            c.post('/api/ingest/', payload, format='json', HTTP_X_AGENT_TOKEN='test-agent-token').status_code, 200,
        )
        self.assertTrue(SystemInfo.objects.filter(hostname='PC-B1').exists())

    def test_ingest_oversized_payload_rejected(self):
        payload = {'hostname': 'PC-B1', 'top_processes': ['x' * 1000] * 5000}
        resp = APIClient().post('/api/ingest/', payload, format='json', HTTP_X_AGENT_TOKEN='test-agent-token')
        self.assertEqual(resp.status_code, 413)

    def test_agent_downloads_require_auth(self):
        self.assertEqual(APIClient().get('/api/agent/script.py?format=raw').status_code, 401)

    # ── SEC-012: telemetry scoping ───────────────────────────────────────────
    def test_student_cannot_read_monitoring(self):
        resp = self.client_for(self.student).get('/api/v1/monitoring/', {'item_id': self.comp_b.id})
        self.assertEqual(resp.status_code, 403)

    # ── SEC-011: account deletion re-auth ────────────────────────────────────
    def test_delete_account_requires_password(self):
        c = self.client_for(self.student)
        self.assertEqual(c.delete('/api/v1/profile/delete/').status_code, 400)
        self.assertTrue(User.objects.filter(username='stu1').exists())
        resp = c.delete('/api/v1/profile/delete/', {'password': 'ProbePass123!'}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.assertFalse(User.objects.filter(username='stu1').exists())

    # ── BUG-005: assignment date validation ──────────────────────────────────
    def test_assignment_end_before_start_rejected(self):
        resp = self.client_for(self.admin).post('/api/v1/privileges/assignments/', {
            'lab': self.lab_a.id, 'user': self.asst_b.id, 'role_type': 'assistant',
            'start_date': '2026-02-01', 'end_date': '2026-01-01',
        }, format='json')
        self.assertEqual(resp.status_code, 400)

    # ── FE-005: contact form ─────────────────────────────────────────────────
    def test_contact_disabled_by_default(self):
        resp = APIClient().post('/api/v1/contact/', {
            'name': 'A', 'email': 'a@example.test', 'subject': 'Hi', 'message': 'Hello',
        }, format='json')
        self.assertEqual(resp.status_code, 503)

    @override_settings(CONTACT_FORM_ENABLED=True, ADMINS=[('Admin', 'admin@example.test')])
    def test_contact_sends_mail_when_enabled(self):
        resp = APIClient().post('/api/v1/contact/', {
            'name': 'A', 'email': 'a@example.test', 'subject': 'Hi', 'message': 'Hello',
        }, format='json')
        self.assertEqual(resp.status_code, 201)
        self.assertEqual(len(mail.outbox) >= 1, True)
