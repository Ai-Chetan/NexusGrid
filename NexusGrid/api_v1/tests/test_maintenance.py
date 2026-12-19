from datetime import timedelta

from django.utils import timezone

from system_layout.models import LabAssignment, MaintenancePlan, MaintenanceVisit

from ..services.maintenance import maintenance_record
from .base import ScopedFixture

PLANS = '/api/v1/maintenance/plans/'


class MaintenanceTests(ScopedFixture):
    """A weekly check on LabA1 that started 20 days ago:

        window 0  [t-20, t-14]  done by asst_a
        window 1  [t-13, t-7]   missed  -> charged to asst_a (LabA1's assistant)
        window 2  [t-6,  t]     open (closes today)
    """

    def setUp(self):
        self.today = timezone.localdate()
        # The fixture's assignments are made today; date them back so the assistant held the lab all along
        # (an assignment without a start date only counts from the day it was made).
        LabAssignment.objects.filter(user=self.asst).update(start_date=self.today - timedelta(days=60))
        self.plan = MaintenancePlan.objects.create(lab=self.lab_a1, title='Weekly check', frequency_days=7,
                                                   start_date=self.today - timedelta(days=20), created_by=self.admin)
        MaintenancePlan.objects.filter(pk=self.plan.pk).update(created_at=timezone.now() - timedelta(days=20))
        self.plan.refresh_from_db()
        MaintenanceVisit.objects.create(plan=self.plan, window_start=self.plan.start_date, performed_by=self.asst,
                                        performed_on=self.today - timedelta(days=18))
        self.done_url = f'{PLANS}{self.plan.id}/complete/'

    def record(self):
        return maintenance_record(self.today - timedelta(days=30), self.today)

    def test_windows_and_history(self):
        row = self.client_for(self.asst).get(PLANS).data['plans'][0]
        self.assertEqual([w['state'] for w in row['recent']], ['done', 'missed', 'open'])
        self.assertEqual(row['current']['days_left'], 0)
        self.assertFalse(row['current']['done'])
        self.assertEqual(row['assistant'], 'asst_a')
        self.assertEqual(self.record()[self.asst.id], {'done': 1, 'missed': 1})

    def test_assistant_logs_current_window_once(self):
        c = self.client_for(self.asst)
        resp = c.post(self.done_url, {'notes': 'dusted, cables ok'}, format='json')
        self.assertEqual(resp.status_code, 201)
        self.assertTrue(resp.data['current']['done'])
        self.assertEqual(resp.data['current']['visit']['performed_by'], 'asst_a')
        self.assertEqual(c.post(self.done_url, {}, format='json').status_code, 400)
        # The open window counts as soon as it is done.
        self.assertEqual(self.record()[self.asst.id], {'done': 2, 'missed': 1})

    def test_who_may_log(self):
        self.assertEqual(self.client_for(self.asst_b).post(self.done_url).status_code, 404)
        for user in (self.admin, self.inc, self.noroles):
            self.assertEqual(self.client_for(user).post(self.done_url).status_code, 403, user)

    def test_paused_or_future_plan_cannot_be_logged(self):
        self.plan.is_active = False
        self.plan.save()
        self.assertEqual(self.client_for(self.asst).post(self.done_url).status_code, 400)
        later = MaintenancePlan.objects.create(lab=self.lab_a1, title='Later', frequency_days=30,
                                               start_date=self.today + timedelta(days=3))
        self.assertEqual(self.client_for(self.asst).post(f'{PLANS}{later.id}/complete/').status_code, 400)

    def test_paused_windows_are_not_missed(self):
        # Paused since before the missed window: the done check still counts, the paused window is not missed.
        self.plan.pauses = [[(self.today - timedelta(days=14)).isoformat(), None]]
        self.plan.is_active = False
        self.plan.save()
        self.assertEqual(self.record()[self.asst.id], {'done': 1, 'missed': 0})
        row = self.client_for(self.asst).get(PLANS).data['plans'][0]
        self.assertEqual([w['state'] for w in row['recent']], ['done', 'paused', 'paused'])

    def test_pause_and_resume_record_the_period(self):
        url = f'{PLANS}{self.plan.id}/'
        c = self.client_for(self.admin)
        self.assertEqual(c.patch(url, {'is_active': False}, format='json').status_code, 200)
        self.plan.refresh_from_db()
        self.assertEqual(self.plan.pauses, [[self.today.isoformat(), None]])
        self.assertEqual(c.patch(url, {'is_active': True}, format='json').status_code, 200)
        self.plan.refresh_from_db()
        self.assertEqual(self.plan.pauses, [[self.today.isoformat(), self.today.isoformat()]])

    def test_assignment_without_start_is_not_charged_for_earlier_windows(self):
        LabAssignment.objects.filter(user=self.asst).update(start_date=None)
        self.assertEqual(self.record()[self.asst.id], {'done': 1, 'missed': 0})

    def test_plan_admin_and_scope(self):
        body = {'lab': self.lab_b1.id, 'title': 'Monthly', 'frequency_days': 30, 'start_date': self.today.isoformat()}
        for user in (self.asst, self.inc, self.noroles):
            self.assertEqual(self.client_for(user).post(PLANS, body, format='json').status_code, 403, user)
        admin = self.client_for(self.admin)
        self.assertEqual(admin.post(PLANS, {**body, 'frequency_days': 0}, format='json').status_code, 400)
        self.assertEqual(admin.post(PLANS, body, format='json').status_code, 201)
        self.assertEqual(len(admin.get(PLANS).data['plans']), 2)
        # Incharge and assistant see only their labs' plans.
        for user in (self.inc, self.asst):
            self.assertEqual([p['lab_name'] for p in self.client_for(user).get(PLANS).data['plans']], ['LabA1'])
        self.assertEqual(self.client_for(self.asst_b).get(PLANS).data['plans'][0]['lab_name'], 'LabB1')

    def test_schedule_is_locked_once_checks_exist(self):
        url = f'{PLANS}{self.plan.id}/'
        admin = self.client_for(self.admin)
        self.assertEqual(admin.patch(url, {'frequency_days': 14}, format='json').status_code, 400)
        resp = admin.patch(url, {'title': 'Weekly hardware check', 'is_active': False}, format='json')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual((resp.data['title'], resp.data['is_active']), ('Weekly hardware check', False))
        self.assertEqual(self.client_for(self.asst).patch(url, {'title': 'x'}, format='json').status_code, 403)
        self.assertEqual(admin.delete(url).status_code, 204)
        self.assertFalse(MaintenanceVisit.objects.exists())

    def test_back_dated_start_does_not_charge_earlier_windows(self):
        # Created today with a start 20 days ago: only the current window is tracked.
        new = MaintenancePlan.objects.create(lab=self.lab_a1, title='Back-dated', frequency_days=7,
                                             start_date=self.today - timedelta(days=20))
        row = next(p for p in self.client_for(self.asst).get(PLANS).data['plans'] if p['id'] == new.id)
        self.assertEqual([w['state'] for w in row['recent']], ['open'])
        self.assertEqual(self.record()[self.asst.id], {'done': 1, 'missed': 1})  # unchanged by the new plan

    def test_missed_check_with_no_assistant_is_charged_to_nobody(self):
        p = MaintenancePlan.objects.create(lab=self.lab_a2, title='Unstaffed', frequency_days=7,
                                           start_date=self.today - timedelta(days=20))
        MaintenancePlan.objects.filter(pk=p.pk).update(created_at=timezone.now() - timedelta(days=20))
        self.assertEqual(self.record()[self.asst.id], {'done': 1, 'missed': 1})
        self.assertEqual(set(self.record()), {self.asst.id})

    def test_checks_appear_on_performance_board(self):
        row = next(r for r in self.client_for(self.admin).get('/api/v1/reports/staff-performance/').data['staff']
                   if r['username'] == 'asst_a')
        self.assertEqual((row['checks_done'], row['checks_missed']), (1, 1))
