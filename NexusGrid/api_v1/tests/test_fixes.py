"""Regression tests for the defects found in the December 2026 manual test run
(Documentation/testing/TEST_REPORT.md). Each test names the defect it covers."""
from datetime import datetime, timedelta

from django.utils import timezone
from rest_framework.test import APIClient

from faults.models import FaultReport
from login_manager.models import User
from monitoring.models import RemoteCommand, SystemInfo
from system_layout.models import MaintenancePlan, MonitoringConfig, System

from ..services.uptime import calculate_daily_uptime, intraday_blocks
from .base import PASSWORD, ScopedFixture

INGEST = '/api/ingest/'
TOKEN = {'HTTP_X_AGENT_TOKEN': 'test-agent-token'}


class UptimeTests(ScopedFixture):
    def snaps(self, boot_times, start, minutes):
        """One report a minute for ``minutes``, boot_time cycling through ``boot_times``."""
        out = []
        for i in range(minutes):
            out.append({'timestamp': start + timedelta(minutes=i), 'boot_time': boot_times[i % len(boot_times)]})
        return out

    def test_agent_restarts_do_not_count_the_same_boot_again(self):  # H10 / A4-B01
        day = timezone.make_aware(datetime(2026, 12, 17))
        boot = (day + timedelta(hours=8)).timestamp()
        # Three agent processes report the same boot with slightly different floats.
        snaps = self.snaps([boot + 0.5088, boot + 0.5094, boot + 0.5086], day + timedelta(hours=8), 180)
        total = calculate_daily_uptime(snaps, day.timestamp())
        self.assertAlmostEqual(total / 3600, 3, delta=0.05)
        self.assertEqual(len(intraday_blocks(snaps)), 1)

    def test_total_never_exceeds_a_day(self):
        day = timezone.make_aware(datetime(2026, 12, 17))
        snaps = self.snaps([(day - timedelta(days=d)).timestamp() for d in (1, 2, 3)], day, 24 * 60)
        self.assertLessEqual(calculate_daily_uptime(snaps, day.timestamp()), 24 * 3600)


class IngestTests(ScopedFixture):
    def ingest(self, **payload):
        return APIClient().post(INGEST, {'hostname': 'PC-A1', **payload}, format='json', **TOKEN)

    def test_manual_non_functional_survives_reports(self):  # H11 / A4-B02
        System.objects.filter(pk=self.sys_a1.pk).update(status='non-functional')
        self.assertEqual(self.ingest(cpu_usage=5).status_code, 200)
        self.sys_a1.refresh_from_db()
        self.assertEqual(self.sys_a1.status, 'non-functional')

    def test_inactive_becomes_active_again(self):
        System.objects.filter(pk=self.sys_a1.pk).update(status='inactive')
        self.ingest(cpu_usage=5)
        self.sys_a1.refresh_from_db()
        self.assertEqual(self.sys_a1.status, 'active')

    def test_report_in_other_letter_case_updates_the_machine(self):  # A4-B15
        System.objects.filter(pk=self.sys_a1.pk).update(status='inactive')
        APIClient().post(INGEST, {'hostname': 'pc-a1', 'cpu_usage': 1}, format='json', **TOKEN)
        self.sys_a1.refresh_from_db()
        self.assertEqual(self.sys_a1.status, 'active')

    def test_nan_and_inf_are_dropped(self):  # H12 / A4-B03
        self.assertEqual(self.ingest(cpu_usage='nan', memory_usage_percent='inf', disk_usage_percent=1e300).status_code, 200)
        latest = SystemInfo.objects.filter(hostname='PC-A1').latest('id')
        self.assertIsNone(latest.cpu_usage)
        self.assertIsNone(latest.memory_usage_percent)
        self.assertIsNone(latest.disk_usage_percent)
        self.assertEqual(self.client_for(self.admin).get('/api/v1/monitoring/').status_code, 200)


class SettingsTests(ScopedFixture):
    def test_out_of_range_settings_are_refused(self):  # H13 / A4-B04
        c = self.client_for(self.admin)
        for field, value in (('offline_detection_threshold_minutes', 2_000_000_000), ('max_log_retention_days', 999999),
                             ('offline_detection_threshold_minutes', 0)):
            self.assertEqual(c.patch('/api/v1/monitoring/config/', {field: value}, format='json').status_code, 400, field)
        self.assertEqual(c.patch('/api/v1/privileges/config/', {'max_labs_per_assistant': 0}, format='json').status_code, 400)

    def test_switching_remote_actions_off_cancels_waiting_ones(self):  # A4-B12
        config = MonitoringConfig.get_config()
        config.remote_actions_enabled = True
        config.save()
        cmd = RemoteCommand.objects.create(batch='00000000-0000-0000-0000-000000000001', hostname_key='pc-a1', hostname='PC-A1',
                                           action='shutdown', requested_by_name='admin1',
                                           expires_at=timezone.now() + timedelta(minutes=5))
        self.client_for(self.admin).patch('/api/v1/monitoring/config/', {'remote_actions_enabled': False}, format='json')
        cmd.refresh_from_db()
        self.assertEqual(cmd.status, RemoteCommand.FAILED)


class WorkRuleTests(ScopedFixture):
    def test_incharge_cannot_delete_a_resolved_fault(self):  # H3 / A3-B02
        FaultReport.objects.filter(pk=self.fault_a1_by_inc.pk).update(status='resolved', resolved_by=self.asst,
                                                                       resolved_at=timezone.now())
        resp = self.client_for(self.inc).delete(f'/api/v1/faults/{self.fault_a1_by_inc.fault_id}/')
        self.assertEqual(resp.status_code, 400)
        self.assertTrue(FaultReport.objects.filter(pk=self.fault_a1_by_inc.pk).exists())

    def test_incharge_cannot_delete_a_decided_request(self):  # H4 / A3-B03
        self.req_a1.status = 'Fulfilled'
        self.req_a1.save()
        self.assertEqual(self.client_for(self.inc).delete(f'/api/v1/resources/{self.req_a1.resource_id}/').status_code, 400)

    def test_bad_dates_and_huge_quantities_are_400(self):  # A3-B11
        c = self.client_for(self.admin)
        self.assertEqual(c.get('/api/v1/faults/?start=notadate').status_code, 200)
        resp = self.client_for(self.inc).post('/api/v1/resources/', {
            'system_name': self.sys_a1.id, 'resource_name': 'x', 'description': 'y', 'quantity': 10**12}, format='json')
        self.assertEqual(resp.status_code, 400)

    def test_deleted_last_row_page_falls_back_to_last_page(self):  # A3-B06
        resp = self.client_for(self.admin).get('/api/v1/faults/?status=all&page=99')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data['page'], resp.data['total_pages'])


class LayoutTests(ScopedFixture):
    def test_duplicate_host_name_is_a_clear_400(self):  # H17 / A2-B02, C1
        c = self.client_for(self.admin)
        resp = c.post('/api/v1/layout/items/', {'name': 'pc-a2', 'item_type': 'computer', 'parent': self.room_a1.id}, format='json')
        self.assertEqual(resp.status_code, 400)
        self.assertIn('PC-A2', str(resp.data))

    def test_assistant_cannot_delete_devices_with_history(self):  # H5 / A2-B07
        resp = self.client_for(self.asst).delete(f'/api/v1/layout/items/{self.pc_a1.id}/')
        self.assertEqual(resp.status_code, 403)
        impact = self.client_for(self.admin).get(f'/api/v1/layout/items/impact/?ids={self.pc_a1.id}').data
        self.assertEqual((impact['devices'], impact['faults'], impact['allowed']), (1, 2, True))


class AccountTests(ScopedFixture):
    def test_last_admin_cannot_delete_their_account(self):  # H1 / A1-B23
        resp = self.client_for(self.admin).delete('/api/v1/profile/delete/', {'password': PASSWORD}, format='json')
        self.assertEqual(resp.status_code, 400)
        self.assertTrue(User.objects.filter(pk=self.admin.pk, is_active=True).exists())

    def test_admin_cannot_change_a_superuser(self):  # H2 / A5-B02
        boss = User.objects.create_superuser('boss', 'boss@example.test', PASSWORD, role='Administrator')
        resp = self.client_for(self.admin).patch(f'/api/v1/users/{boss.id}/', {'role': 'No Roles'}, format='json')
        self.assertEqual(resp.status_code, 403)

    def test_deleting_an_account_keeps_shared_history(self):  # H6 / A1-B16
        faults_before = FaultReport.objects.count()
        resp = self.client_for(self.inc).delete('/api/v1/profile/delete/', {'password': PASSWORD}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(FaultReport.objects.count(), faults_before)
        self.inc.refresh_from_db()
        self.assertFalse(self.inc.is_active)
        self.assertFalse(self.inc.has_usable_password())

    def test_weak_passwords_are_refused(self):  # H7 / A1-B12
        resp = self.client_for(self.asst).post('/api/v1/profile/update/', {
            'action': 'change_password', 'new_value': 'password', 'current_password': PASSWORD}, format='json')
        self.assertEqual(resp.status_code, 400)

    def test_over_long_username_is_400(self):  # A1-B14
        resp = self.client_for(self.asst).post('/api/v1/profile/update/', {
            'action': 'change_username', 'new_value': 'a' * 200, 'current_password': PASSWORD}, format='json')
        self.assertEqual(resp.status_code, 400)


class MaintenancePauseTests(ScopedFixture):
    def test_new_plans_start_with_no_pauses(self):
        plan = MaintenancePlan.objects.create(lab=self.lab_a1, title='x', frequency_days=7, start_date=timezone.localdate())
        self.assertEqual(plan.pauses, [])
