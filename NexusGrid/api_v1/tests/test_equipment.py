"""Equipment staff ask for themselves, and lab requests passed on to the administrators."""
from importlib import import_module

from django.apps import apps

from api_v1.models import Notification
from resources.models import EquipmentRequest, ResourceRequest

from .base import ScopedFixture

URL = '/api/v1/equipment/'
BODY = {
    'category': 'Laptop', 'reason': 'Old one died', 'job_domain': 'Teaching', 'job_details': 'Data science lab',
    'configuration': '16 GB RAM', 'brand': 'Dell', 'reference_url': 'https://example.test/laptop',
}


class EquipmentTests(ScopedFixture):
    def make(self, user=None, **kw):
        return EquipmentRequest.objects.create(requested_by=user or self.inc, **{
            'category': 'Laptop', 'reason': 'r', 'job_domain': 'd', **kw})

    def move(self, ids, status, note='', user=None):
        return self.client_for(user or self.admin).post(f'{URL}status/', {'ids': ids, 'status': status, 'note': note}, format='json')

    def test_lab_staff_ask_and_admins_are_told(self):
        for user, code in ((self.inc, 201), (self.asst, 201), (self.admin, 403), (self.noroles, 403)):
            with self.subTest(user=user.username):
                self.assertEqual(self.client_for(user).post(URL, BODY, format='json').status_code, code)
        told = Notification.objects.filter(related_to='equipment_request')
        self.assertEqual(set(told.values_list('recipient_id', flat=True)), {self.admin.id})
        self.assertEqual(told.count(), 2)

    def test_a_requester_without_a_lab_can_still_ask(self):
        from system_layout.models import LabAssignment
        LabAssignment.objects.filter(user=self.inc).delete()
        self.assertEqual(self.client_for(self.inc).post(URL, BODY, format='json').status_code, 201)

    def test_input_is_checked(self):
        c = self.client_for(self.inc)
        for patch in ({'reason': ''}, {'job_domain': ' '}, {'category': 'Car'}, {'quantity': 0},
                      {'reference_url': 'javascript:alert(1)'}, {'category': 'Component'}):
            with self.subTest(patch=patch):
                self.assertEqual(c.post(URL, {**BODY, **patch}, format='json').status_code, 400)
        # The requester cannot decide their own request.
        res = c.post(URL, {**BODY, 'status': 'Approved', 'admin_note': 'ok'}, format='json')
        self.assertEqual((res.data['status'], res.data['admin_note']), ('Pending', ''))

    def test_staff_see_only_their_own(self):
        mine, other = self.make(), self.make(self.asst)
        ids = lambda u: {r['id'] for r in self.client_for(u).get(URL).data['results']}  # noqa: E731
        self.assertEqual(ids(self.inc), {mine.id})
        self.assertEqual(ids(self.asst), {other.id})
        self.assertEqual(ids(self.admin), {mine.id, other.id})
        self.assertEqual(self.client_for(self.noroles).get(URL).status_code, 403)
        c = self.client_for(self.inc)
        for call in (c.get, c.patch, c.delete):
            self.assertEqual(call(f'{URL}{other.id}/').status_code, 404)

    def test_counts_cover_every_status_whatever_the_filter(self):
        self.make(), self.make(), self.make(self.asst, status='Approved')
        data = self.client_for(self.admin).get(f'{URL}?status=Approved').data
        self.assertEqual(data['count'], 1)
        self.assertEqual(data['counts'], {'Pending': 2, 'Submitted': 0, 'Approved': 1, 'Rejected': 0, 'Issued': 0})
        self.assertEqual(data['results'][0]['labs'], ['LabA1'])
        self.assertEqual(self.client_for(self.inc).get(URL).data['counts']['Approved'], 0)

    def test_requester_edits_and_withdraws_only_while_pending(self):
        eq = self.make()
        c = self.client_for(self.inc)
        url = f'{URL}{eq.id}/'
        self.assertEqual(c.patch(url, {'brand': 'HP'}, format='json').data['brand'], 'HP')
        self.assertEqual(c.patch(url, {'category': 'Other'}, format='json').status_code, 400)   # needs an item name
        self.assertEqual(self.move([eq.id], 'Submitted').status_code, 200)
        self.assertEqual(c.patch(url, {'brand': 'Asus'}, format='json').status_code, 400)
        self.assertEqual(c.delete(url).status_code, 400)
        eq.refresh_from_db()
        self.assertEqual(eq.brand, 'HP')
        self.assertEqual(self.client_for(self.admin).delete(url).status_code, 204)
        self.assertEqual(c.delete(f'{URL}{self.make().id}/').status_code, 204)

    def test_bulk_status_tells_each_requester(self):
        a, b = self.make(), self.make(self.asst)
        self.assertEqual(self.move([a.id, b.id], 'Submitted').data, {'updated': 2})
        self.assertEqual(self.move([a.id], 'Approved', 'Order placed').status_code, 200)
        a.refresh_from_db()
        self.assertEqual((a.status, a.admin_note, a.updated_by), ('Approved', 'Order placed', self.admin))
        notes = Notification.objects.filter(related_to='equipment_status_update')
        self.assertEqual(notes.filter(recipient=self.inc).count(), 2)
        self.assertEqual(notes.filter(recipient=self.asst).count(), 1)
        self.assertTrue(notes.filter(recipient=self.inc, message__contains='Order placed').exists())

    def test_bulk_status_is_all_or_nothing(self):
        a, b = self.make(), self.make(status='Issued')
        self.assertEqual(self.move([a.id, b.id], 'Submitted').status_code, 400)
        self.assertEqual(self.move([a.id, 99999], 'Submitted').status_code, 400)
        self.assertEqual(self.move([a.id], 'Approved').status_code, 400)     # management has not seen it
        self.assertEqual(self.move([a.id], 'Rejected').status_code, 400)     # needs a reason
        a.refresh_from_db()
        self.assertEqual(a.status, 'Pending')
        self.assertFalse(Notification.objects.filter(related_to='equipment_status_update').exists())

    def test_only_admins_change_status(self):
        eq = self.make()
        for user in (self.inc, self.asst, self.noroles):
            self.assertEqual(self.move([eq.id], 'Submitted', user=user).status_code, 403)

    def test_admin_home_counts_what_waits(self):
        self.make(), self.make(status='Submitted')
        totals = self.client_for(self.admin).get('/api/v1/home/').data['totals']
        self.assertEqual((totals['equipment_pending'], totals['equipment_submitted']), (1, 1))


class CostTests(ScopedFixture):
    """Every request has a cost, and the budget counts it once it is supplied."""

    def equipment(self, **kw):
        return EquipmentRequest.objects.create(requested_by=self.inc, category='Laptop', reason='r', job_domain='d', **kw)

    def budget(self):
        data = self.client_for(self.admin).get('/api/v1/admin/budget-summary/').data
        return data['grand_expected_cost'], data['grand_total_cost']

    def status(self, ids, status, **extra):
        return self.client_for(self.admin).post(f'{URL}status/', {'ids': ids, 'status': status, **extra}, format='json')

    def test_cost_defaults_to_zero(self):
        c = self.client_for(self.inc)
        self.assertEqual(c.post(URL, BODY, format='json').data['line_total'], 0)
        lab = {'system_id': self.sys_a1.id, 'resource_name': 'SSD', 'description': 'slow'}
        self.assertEqual(c.post('/api/v1/resources/', lab, format='json').data['line_total'], 0)
        # Fulfilled with the cost left empty.
        res = self.client_for(self.admin).patch(
            f'/api/v1/resources/{self.req_a1.resource_id}/', {'status': 'Fulfilled', 'cost': None}, format='json')
        self.assertEqual((res.status_code, res.data['line_total']), (200, 0))

    def test_requester_gives_and_corrects_an_approximate_cost(self):
        c = self.client_for(self.inc)
        eq = c.post(URL, {**BODY, 'cost': '50000', 'quantity': 2}, format='json').data
        self.assertEqual(eq['line_total'], 100000)
        self.assertEqual(c.patch(f"{URL}{eq['id']}/", {'cost': '45000.50'}, format='json').data['line_total'], 90001)
        self.assertEqual(c.post(URL, {**BODY, 'cost': '-1'}, format='json').status_code, 400)
        url = f'/api/v1/resources/{self.req_a1.resource_id}/'
        self.assertEqual(c.patch(url, {'cost': '2500'}, format='json').data['line_total'], 2500)
        self.assertEqual(c.patch(url, {'cost': '-5'}, format='json').status_code, 400)
        # The approximation stands if it is fulfilled without another figure.
        res = self.client_for(self.admin).patch(url, {'status': 'Fulfilled'}, format='json')
        self.assertEqual(res.data['line_total'], 2500)

    def test_admin_sets_the_final_cost(self):
        a, b = self.equipment(status='Approved', cost=50000), self.equipment(status='Approved', cost=300)
        self.assertEqual(self.status([a.id, b.id], 'Issued', costs={str(a.id): '47999.99'}).status_code, 200)
        a.refresh_from_db(), b.refresh_from_db()
        self.assertEqual((str(a.cost), str(b.cost)), ('47999.99', '300.00'))
        other = self.equipment()
        for costs in ({str(other.id): '5'}, {str(a.id): '-5'}, {'x': '5'}):
            self.assertEqual(self.status([a.id], 'Approved', costs=costs).status_code, 400)

    def test_budget_counts_equipment_and_separates_spent_from_expected(self):
        self.req_a1.cost, self.req_a1.status = 100, 'Fulfilled'
        self.req_a1.save()
        ResourceRequest.objects.filter(pk=self.req_b1.pk).update(cost=10, quantity=3)            # expected 30
        self.equipment(status='Issued', cost=1000, quantity=2)                                   # spent 2000
        self.equipment(status='Approved', cost=500), self.equipment(cost=7)                      # expected 507
        self.equipment(status='Rejected', cost=99999)
        ResourceRequest.objects.create(system_name=self.sys_a1, requested_by=self.inc, resource_name='x', description='y',
                                       cost=88888, status='Denied')
        self.assertEqual(self.budget(), (537, 2100))
        month = self.client_for(self.admin).get('/api/v1/admin/budget-summary/').data['months'][0]
        self.assertEqual((month['request_count'], month['equipment_count'], month['distinct_requesters']), (7, 4, 2))

    def test_home_spending_and_cost_report_include_issued_equipment(self):
        eq = self.equipment(status='Approved', cost=1000)
        home = lambda: self.client_for(self.admin).get('/api/v1/home/').data['spending']['this_month']  # noqa: E731
        self.assertEqual(home(), 0)
        self.status([eq.id], 'Issued')
        self.assertEqual(home(), 1000)
        report = self.client_for(self.admin).get('/api/v1/reports/replacement-costs/').data
        self.assertEqual(report['grand_total'], 1000)
        # Open lab requests are listed with their departments but add nothing to the totals.
        self.assertEqual([d['department'] for d in report['departments'] if d['subtotal']], ['Equipment for staff'])


class ForwardingTests(ScopedFixture):
    def forward(self, user, req, note=''):
        return self.client_for(user).post(f'/api/v1/resources/{req.resource_id}/forward/', {'note': note}, format='json')

    def queue(self, user, name):
        return {r['resource_id'] for r in self.client_for(user).get(f'/api/v1/resources/?queue={name}').data['results']}

    def test_assistant_forwards_an_incharge_request(self):
        self.assertEqual(self.queue(self.admin, 'admin'), set())
        res = self.forward(self.asst, self.req_a1, 'Not in stock')
        self.assertEqual(res.status_code, 200)
        self.assertEqual((res.data['forwarded']['by_username'], res.data['forwarded']['note']), ('asst_a', 'Not in stock'))
        self.assertEqual(self.queue(self.admin, 'admin'), {self.req_a1.resource_id})
        self.assertEqual(self.queue(self.inc, 'issues'), {self.req_a1.resource_id})   # still followed as an issue
        self.assertEqual(self.client_for(self.asst).get('/api/v1/home/').data['requests']['count'], 0)
        urls = dict(Notification.objects.values_list('recipient_id', 'target_url'))
        self.assertIn('/app/requests?tab=lab', urls[self.admin.id])
        self.assertIn('/app/issues?tab=needs', urls[self.inc.id])
        # Once forwarded the decision is the admin's, and it cannot be forwarded twice.
        url = f'/api/v1/resources/{self.req_a1.resource_id}/'
        self.assertEqual(self.client_for(self.asst).patch(url, {'status': 'Fulfilled'}, format='json').status_code, 403)
        self.assertEqual(self.forward(self.asst, self.req_a1).status_code, 400)
        self.assertEqual(self.client_for(self.admin).patch(url, {'status': 'Fulfilled'}, format='json').status_code, 200)

    def test_who_may_forward(self):
        for user, code in ((self.admin, 403), (self.inc, 403), (self.noroles, 403), (self.asst_b, 404)):
            with self.subTest(user=user.username):
                self.assertEqual(self.forward(user, self.req_a1).status_code, code)

    def test_assistant_still_supplies_what_was_not_forwarded(self):
        res = self.client_for(self.asst).patch(f'/api/v1/resources/{self.req_a1.resource_id}/', {'status': 'Fulfilled'}, format='json')
        self.assertEqual(res.status_code, 200)

    def test_assistant_own_request_goes_to_the_admins(self):
        body = {'system_id': self.sys_a1.id, 'resource_name': 'SSD', 'description': 'slow disk'}
        rid = self.client_for(self.asst).post('/api/v1/resources/', body, format='json').data['resource_id']
        self.assertEqual(self.queue(self.admin, 'admin'), {rid})
        self.assertNotIn(rid, self.queue(self.admin, 'issues'))
        self.assertTrue(Notification.objects.filter(recipient=self.admin, related_to='resource_request').exists())

    def test_request_from_a_lab_without_an_assistant_reaches_the_admins(self):
        from system_layout.models import LabAssignment
        LabAssignment.objects.filter(user=self.asst).delete()
        body = {'system_id': self.sys_a1.id, 'resource_name': 'SSD', 'description': 'slow disk'}
        self.client_for(self.inc).post('/api/v1/resources/', body, format='json')
        self.assertTrue(Notification.objects.filter(recipient=self.admin, related_to='resource_request').exists())

    def test_migration_moves_only_assistant_requests(self):
        mine = ResourceRequest.objects.create(system_name=self.sys_a1, requested_by=self.asst, resource_name='x', description='y')
        import_module('resources.migrations.0006_forward_assistant_requests').forward_assistant_requests(apps, None)
        mine.refresh_from_db()
        self.req_a1.refresh_from_db()
        self.assertEqual((mine.forwarded_at, mine.forwarded_by), (mine.requested_at, self.asst))
        self.assertIsNone(self.req_a1.forwarded_at)
