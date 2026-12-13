from datetime import timedelta

from django.utils import timezone

from api_v1.models import Notification
from faults.models import FaultReport, ResolutionFeedback
from login_manager.models import User

from .base import PASSWORD, ScopedFixture

URL = '/api/v1/reports/staff-performance/'


class StaffPerformanceTests(ScopedFixture):
    """asst_a: 3 severe, fast fixes, one of which failed again. asst_b: 3 trivial, slow fixes that held."""

    @classmethod
    def setUpTestData(cls):
        super().setUpTestData()
        cls.idle = User.objects.create_user('asst_idle', 'asst_idle@example.test', PASSWORD, role='Lab Assistant')
        t0 = timezone.now() - timedelta(days=20)

        def resolved(system, by, risk, ftype, hours):
            f = FaultReport.objects.create(system_name=system, reported_by=cls.inc, fault_type=ftype,
                                           risk_factor=risk, description='x', status='resolved', resolved_by=by)
            FaultReport.objects.filter(pk=f.pk).update(reported_at=t0, resolved_at=t0 + timedelta(hours=hours))

        resolved(cls.sys_a1, cls.asst, 5, 'Hardware', 2)
        resolved(cls.sys_a1, cls.asst, 4, 'Hardware', 2)
        resolved(cls.sys_a1, cls.asst, 3, 'Software', 2)
        # Same machine, same type, two days after the Software fix: that fix did not hold.
        again = FaultReport.objects.create(system_name=cls.sys_a1, reported_by=cls.inc, fault_type='Software', description='again')
        FaultReport.objects.filter(pk=again.pk).update(reported_at=t0 + timedelta(days=2))
        for _ in range(3):
            resolved(cls.sys_b1, cls.asst_b, 1, 'Network', 10)

    def test_admin_sees_ranked_board(self):
        data = self.client_for(self.admin).get(URL).data
        rows = {r['username']: r for r in data['staff']}
        a, b, idle = rows['asst_a'], rows['asst_b'], rows['asst_idle']

        self.assertEqual(data['ranked_count'], 2)
        self.assertEqual([r['username'] for r in data['staff']], ['asst_a', 'asst_b', 'asst_idle'])
        self.assertEqual((a['faults_resolved'], a['severity_points'], a['critical_resolved']), (3, 12, 2))
        self.assertEqual((a['avg_resolution_hours'], a['repeat_faults']), (2.0, 1))
        self.assertEqual((b['avg_resolution_hours'], b['repeat_faults']), (10.0, 0))
        # No requests, ratings or maintenance plans: those drop and 25/15/20 rescales over 60.
        for k in ('support', 'rating', 'maintenance'):
            self.assertIsNone(a['components'][k])
        self.assertAlmostEqual(a['score'], (100 * 25 + 100 * 15 + 66.67 * 20) / 60, places=0)
        self.assertAlmostEqual(b['score'], (25 * 25 + 20 * 15 + 100 * 20) / 60, places=0)
        self.assertEqual((a['rank'], a['award'], b['rank'], b['award']), (1, 'Gold', 2, 'Silver'))
        self.assertEqual(a['labs'], ['LabA1'])
        self.assertFalse(idle['eligible'])
        self.assertIsNone(idle['rank'])

    def test_range_excludes_older_resolutions(self):
        today = timezone.localdate().isoformat()
        data = self.client_for(self.admin).get(URL, {'start': today, 'end': today}).data
        self.assertEqual(data['ranked_count'], 0)
        self.assertTrue(all(r['faults_resolved'] == 0 for r in data['staff']))

    def test_assistant_sees_only_own_row(self):
        data = self.client_for(self.asst_b).get(URL).data
        self.assertEqual([r['username'] for r in data['staff']], ['asst_b'])
        self.assertEqual(data['staff'][0]['rank'], 2)
        self.assertEqual(data['ranked_count'], 2)

    def test_access(self):
        for user, code in ((self.admin, 200), (self.asst, 200), (self.inc, 403), (self.noroles, 403), (None, 403)):
            self.assertEqual(self.client_for(user).get(URL).status_code, code, user)

    def test_bad_range(self):
        resp = self.client_for(self.admin).get(URL, {'start': '2026-02-01', 'end': '2026-01-01'})
        self.assertEqual(resp.status_code, 400)


class ResolutionFeedbackTests(ScopedFixture):
    """inc_a reported fault_a1_by_inc; asst_a resolves it, then inc_a rates it."""

    def setUp(self):
        self.fault = self.fault_a1_by_inc
        resp = self.client_for(self.asst).patch(f'/api/v1/faults/{self.fault.fault_id}/',
                                                {'status': 'resolved', 'resolution_summary': 'swapped PSU'}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.url = f'/api/v1/faults/{self.fault.fault_id}/feedback/'

    def test_reporter_rates_fix_and_assistant_is_told(self):
        resp = self.client_for(self.inc).put(self.url, {'rating': 4, 'comment': 'quick'}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data['feedback']['rating'], 4)
        self.assertEqual(resp.data['feedback']['staff_username'], 'asst_a')
        self.assertTrue(Notification.objects.filter(recipient=self.asst, related_id=self.fault.fault_id,
                                                    message__contains='4/5').exists())
        # Re-rating replaces, never duplicates.
        self.assertEqual(self.client_for(self.inc).put(self.url, {'rating': 5}, format='json').status_code, 200)
        self.assertEqual(ResolutionFeedback.objects.get(fault=self.fault).rating, 5)
        # The rating is visible on the fault to the assistant who fixed it.
        seen = self.client_for(self.asst).get(f'/api/v1/faults/{self.fault.fault_id}/').data
        self.assertEqual(seen['feedback']['rating'], 5)

    def test_complaint_needs_reason_and_alerts_admins(self):
        c = self.client_for(self.inc)
        self.assertEqual(c.put(self.url, {'rating': 1, 'is_complaint': True}, format='json').status_code, 400)
        resp = c.put(self.url, {'rating': 1, 'is_complaint': True, 'comment': 'still crashes'}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(Notification.objects.filter(recipient=self.admin, message__contains='complaint').exists())

    def test_who_may_rate(self):
        body = {'rating': 3}
        # Another incharge cannot see the fault at all; others are not incharges.
        self.assertEqual(self.client_for(self.inc_b).put(self.url, body, format='json').status_code, 404)
        for user in (self.admin, self.asst, self.noroles):
            self.assertEqual(self.client_for(user).put(self.url, body, format='json').status_code, 403, user)
        self.assertEqual(self.client_for(self.inc).put(self.url, {'rating': 6}, format='json').status_code, 400)

    def test_unresolved_fault_cannot_be_rated(self):
        self.client_for(self.asst).patch(f'/api/v1/faults/{self.fault.fault_id}/', {'status': 'unaddressed'}, format='json')
        self.assertEqual(self.client_for(self.inc).put(self.url, {'rating': 3}, format='json').status_code, 400)

    def test_rating_and_complaint_feed_the_score(self):
        self.client_for(self.inc).put(self.url, {'rating': 2, 'is_complaint': True, 'comment': 'came back'}, format='json')
        # Two more fixes so asst_a is ranked.
        for f in (self.fault_a1,):
            self.client_for(self.asst).patch(f'/api/v1/faults/{f.fault_id}/', {'status': 'resolved', 'resolution_summary': 'x'}, format='json')
        extra = FaultReport.objects.create(system_name=self.sys_a1, reported_by=self.inc, fault_type='Network', description='y')
        self.client_for(self.asst).patch(f'/api/v1/faults/{extra.fault_id}/', {'status': 'resolved', 'resolution_summary': 'x'}, format='json')

        row = self.client_for(self.admin).get(URL).data['staff'][0]
        self.assertEqual((row['username'], row['ratings_count'], row['avg_rating'], row['complaints']), ('asst_a', 1, 2.0, 1))
        self.assertEqual(row['components']['rating'], 25.0)
        self.assertAlmostEqual(row['components']['quality'], 100 * (1 - 1 / 3), places=0)
