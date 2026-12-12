"""Role × endpoint access matrix, including out-of-scope ids.

inc / asst hold LabA1 only. Every *_b1 id belongs to another lab: reads of it
must be 404 (not 403, so existence is not confirmed) and writes must fail.
"""
from datetime import date

from django.urls import URLPattern, get_resolver
from rest_framework.permissions import AllowAny

from api_v1 import urls as api_urls
from api_v1.access import ScopedAPIView
from faults.models import FaultReport
from login_manager.models import User
from resources.models import ResourceRequest
from system_layout.models import Lab, LabAssignment, LayoutItem, System

from .base import ScopedFixture

ROLES = ('admin', 'inc', 'asst', 'none')


class AccessMatrixTests(ScopedFixture):
    def users(self):
        return {'admin': self.admin, 'inc': self.inc, 'asst': self.asst, 'none': self.noroles}

    def check(self, method, url, expected, body=None):
        """expected: {role: status} for each of ROLES."""
        for role, user in self.users().items():
            with self.subTest(role=role, method=method, url=url):
                c = self.client_for(user)
                resp = getattr(c, method.lower())(url, body, format='json') if body is not None else getattr(c, method.lower())(url)
                self.assertEqual(resp.status_code, expected[role], f'{role} {method} {url}: {getattr(resp, "data", resp.content)!r}'[:400])

    # ── Who can open what ────────────────────────────────────────────────
    def test_profile_endpoints_open_to_every_account(self):
        self.check('GET', '/api/v1/auth/me/', dict(admin=200, inc=200, asst=200, none=200))
        self.check('POST', '/api/v1/profile/update/', dict(admin=400, inc=400, asst=400, none=400),
                   body={'action': 'change_username', 'new_value': 'x', 'current_password': 'wrong'})

    def test_no_roles_account_gets_nothing_else(self):
        c = self.client_for(self.noroles)
        for url in ['/api/v1/home/', '/api/v1/notifications/', '/api/v1/layout/view/', '/api/v1/layout/items/',
                    '/api/v1/layout/systems/', '/api/v1/layout/labs/', '/api/v1/faults/', '/api/v1/resources/',
                    '/api/v1/monitoring/', f'/api/v1/monitoring/?item_id={self.pc_a1.id}', '/api/v1/reports/',
                    '/api/v1/privileges/assignments/', '/api/v1/users/', '/api/system-status/',
                    f'/api/v1/layout/items/{self.room_a1.id}/', f'/api/v1/layout/breadcrumb/{self.room_a1.id}/',
                    f'/api/v1/layout/systems/{self.sys_a1.id}/', f'/api/v1/layout/labs/{self.lab_a1.id}/',
                    f'/api/v1/layout/systems/lookup/?code=NGSYS-{self.sys_a1.id}']:
            with self.subTest(url=url):
                self.assertEqual(c.get(url).status_code, 403)
        for url, body in [('/api/v1/faults/', {'system_id': self.sys_a1.id, 'fault_type': 'Hardware', 'description': 'probe probe'}),
                          ('/api/v1/resources/', {'system_id': self.sys_a1.id, 'resource_name': 'x', 'description': 'probe'}),
                          ('/api/v1/layout/items/', {'name': 'x', 'item_type': 'building'})]:
            with self.subTest(url=url):
                self.assertEqual(c.post(url, body, format='json').status_code, 403)

    def test_home_and_notifications(self):
        self.check('GET', '/api/v1/home/', dict(admin=200, inc=200, asst=200, none=403))
        self.check('GET', '/api/v1/notifications/', dict(admin=200, inc=200, asst=200, none=403))
        self.check('POST', '/api/v1/notifications/', dict(admin=201, inc=403, asst=403, none=403),
                   body={'message': 'hello', 'send_to_all': True})

    # ── Layout ───────────────────────────────────────────────────────────
    def test_layout_reads(self):
        self.check('GET', '/api/v1/layout/view/', dict(admin=200, inc=200, asst=200, none=403))
        self.check('GET', f'/api/v1/layout/view/?parent_id={self.room_a1.id}', dict(admin=200, inc=200, asst=200, none=403))
        for out_of_scope in (self.room_b1, self.building_a, self.floor_a, self.room_a2):
            self.check('GET', f'/api/v1/layout/view/?parent_id={out_of_scope.id}', dict(admin=200, inc=404, asst=404, none=403))
            self.check('GET', f'/api/v1/layout/items/{out_of_scope.id}/', dict(admin=200, inc=404, asst=404, none=403))
            self.check('GET', f'/api/v1/layout/breadcrumb/{out_of_scope.id}/', dict(admin=200, inc=404, asst=404, none=403))
        self.check('GET', f'/api/v1/layout/items/{self.pc_b1.id}/', dict(admin=200, inc=404, asst=404, none=403))

    def test_scoped_users_land_in_their_labs_with_no_path_above(self):
        for user in (self.inc, self.asst):
            c = self.client_for(user)
            root = c.get('/api/v1/layout/view/').data
            self.assertIsNone(root['node'])
            self.assertEqual([r['id'] for r in root['children']], [self.room_a1.id])
            inside = c.get(f'/api/v1/layout/view/?parent_id={self.room_a1.id}').data
            self.assertEqual([cr['id'] for cr in inside['crumbs']], [self.room_a1.id])
            self.assertEqual([r['id'] for r in inside['children']], [self.pc_a1.id])
            crumb = c.get(f'/api/v1/layout/breadcrumb/{self.pc_a1.id}/').data
            self.assertEqual([x['id'] for x in crumb], [self.room_a1.id, self.pc_a1.id])
            item = c.get(f'/api/v1/layout/items/{self.room_a1.id}/').data
            self.assertIsNone(item['parent'])
            self.assertIsNone(item['parent_name'])
            # Root listing of items and lists filtered by an out-of-scope parent are empty.
            self.assertEqual([i['id'] for i in c.get('/api/v1/layout/items/').data], [self.room_a1.id])
            self.assertEqual(c.get(f'/api/v1/layout/items/?parent_id={self.room_b1.id}').data, [])
            self.assertEqual(c.get(f'/api/v1/layout/items/?parent_id={self.building_a.id}').data, [])
        admin_crumb = self.client_for(self.admin).get(f'/api/v1/layout/breadcrumb/{self.pc_a1.id}/').data
        self.assertEqual(len(admin_crumb), 4)

    def test_layout_view_permissions_flags(self):
        inc_view = self.client_for(self.inc).get(f'/api/v1/layout/view/?parent_id={self.room_a1.id}').data
        self.assertFalse(inc_view['can']['edit'])
        asst_view = self.client_for(self.asst).get(f'/api/v1/layout/view/?parent_id={self.room_a1.id}').data
        self.assertTrue(asst_view['can']['edit'])
        self.assertIn('computer', asst_view['can']['child_types'])
        self.assertNotIn('assignments', asst_view['lab'])
        admin_view = self.client_for(self.admin).get(f'/api/v1/layout/view/?parent_id={self.room_a1.id}').data
        self.assertTrue(admin_view['can']['assign'])
        self.assertEqual({a['username'] for a in admin_view['lab']['assignments']}, {'inc_a', 'asst_a'})

    def test_layout_view_rolls_up_container_health(self):
        root = self.client_for(self.admin).get('/api/v1/layout/view/').data
        block_a = next(c for c in root['children'] if c['id'] == self.building_a.id)
        self.assertEqual(block_a['stats']['devices'], 2)          # PC-A1 + PC-A2
        self.assertEqual(block_a['stats']['faults'], 3)           # fault_a1, fault_a1_by_inc, fault_a2
        self.assertEqual({r['name'] for r in block_a['stats']['rooms']}, {'LabA1', 'LabA2'})
        mine = self.client_for(self.asst).get('/api/v1/layout/view/').data['children'][0]
        self.assertEqual(mine['stats']['devices'], 1)
        self.assertEqual(mine['stats']['rooms'], [])               # a room lists no sub-rooms

    def test_layout_writes(self):
        new_pc = {'name': 'PC-NEW', 'item_type': 'computer', 'parent': self.room_a1.id}
        self.assertEqual(self.client_for(self.inc).post('/api/v1/layout/items/', new_pc, format='json').status_code, 403)
        self.assertEqual(self.client_for(self.asst).post('/api/v1/layout/items/', new_pc, format='json').status_code, 201)
        self.assertTrue(System.objects.filter(host_name='PC-NEW', lab=self.lab_a1).exists())
        # Assistant cannot add into another lab, nor add rooms on the floor above their lab.
        c = self.client_for(self.asst)
        self.assertEqual(c.post('/api/v1/layout/items/', {**new_pc, 'name': 'X', 'parent': self.room_b1.id}, format='json').status_code, 400)
        self.assertEqual(c.post('/api/v1/layout/items/', {'name': 'R', 'item_type': 'room', 'parent': self.floor_a.id}, format='json').status_code, 400)
        self.assertEqual(c.post('/api/v1/layout/items/', {'name': 'B', 'item_type': 'building'}, format='json').status_code, 403)

    def test_assistant_cannot_rename_or_delete_containers(self):
        c = self.client_for(self.asst)
        # The building/floor above their lab used to be editable (and force-deletable).
        self.assertEqual(c.patch(f'/api/v1/layout/items/{self.building_a.id}/', {'name': 'Gone'}, format='json').status_code, 404)
        self.assertEqual(c.delete(f'/api/v1/layout/items/{self.building_a.id}/?force=true').status_code, 404)
        self.assertEqual(c.delete(f'/api/v1/layout/items/{self.floor_a.id}/?force=true').status_code, 404)
        self.assertEqual(c.patch(f'/api/v1/layout/items/{self.room_a1.id}/', {'name': 'Renamed'}, format='json').status_code, 403)
        self.assertEqual(c.patch(f'/api/v1/layout/items/{self.pc_b1.id}/', {'name': 'X'}, format='json').status_code, 404)
        self.assertTrue(LayoutItem.objects.filter(pk=self.building_a.pk, name='Block A').exists())
        # Devices in their own lab: allowed, and the System follows the rename.
        self.assertEqual(c.patch(f'/api/v1/layout/items/{self.pc_a1.id}/', {'name': 'PC-A1x'}, format='json').status_code, 200)
        self.assertEqual(System.objects.get(pk=self.sys_a1.pk).host_name, 'PC-A1x')
        self.assertEqual(self.client_for(self.inc).delete(f'/api/v1/layout/items/{self.pc_a1.id}/').status_code, 403)

    def test_bulk_layout_operations(self):
        c = self.client_for(self.asst)
        body = {'parent': self.room_a1.id, 'items': [{'name': f'BULK-{i}', 'item_type': 'computer'} for i in range(3)]}
        resp = c.post('/api/v1/layout/items/bulk/', body, format='json')
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(System.objects.filter(host_name__startswith='BULK-', lab=self.lab_a1).count(), 3)
        self.assertEqual(c.post('/api/v1/layout/items/bulk/', {**body, 'parent': self.room_b1.id}, format='json').status_code, 400)
        self.assertEqual(c.post('/api/v1/layout/items/bulk/', {'parent': None, 'items': [{'name': 'B', 'item_type': 'building'}]},
                                format='json').status_code, 403)
        # Staged edits: in scope saves atomically, one out-of-scope id rejects the whole save.
        resp = c.patch('/api/v1/layout/items/bulk/', {'updates': [{'id': self.pc_a1.id, 'position_x': 48}], 'deletes': []}, format='json')
        self.assertEqual(resp.status_code, 200)
        resp = c.patch('/api/v1/layout/items/bulk/', {'updates': [{'id': self.pc_a1.id, 'position_x': 96},
                                                                   {'id': self.pc_b1.id, 'position_x': 96}]}, format='json')
        self.assertEqual(resp.status_code, 404)
        self.assertEqual(LayoutItem.objects.get(pk=self.pc_a1.pk).position_x, 48)
        self.assertEqual(c.patch('/api/v1/layout/items/bulk/', {'deletes': [self.room_a1.id]}, format='json').status_code, 403)
        self.assertEqual(self.client_for(self.inc).patch('/api/v1/layout/items/bulk/', {'deletes': []}, format='json').status_code, 403)

    def test_admin_quick_build_creates_labs_and_systems(self):
        tree = [{'name': 'Block C', 'item_type': 'building', 'children': [
            {'name': 'C Floor 1', 'item_type': 'floor', 'children': [
                {'name': 'LabC1', 'item_type': 'room', 'children': [
                    {'name': 'PC-C1', 'item_type': 'computer'}, {'name': 'PC-C2', 'item_type': 'computer'}]}]}]}]
        resp = self.client_for(self.admin).post('/api/v1/layout/items/bulk/', {'parent': None, 'items': tree}, format='json')
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(resp.data['created'], 5)
        lab = Lab.objects.get(lab_name='LabC1')
        self.assertEqual(lab.location, 'Block C > C Floor 1')
        self.assertEqual(System.objects.filter(lab=lab).count(), 2)
        bad = [{'name': 'Bad', 'item_type': 'computer'}]
        self.assertEqual(self.client_for(self.admin).post('/api/v1/layout/items/bulk/', {'parent': None, 'items': bad}, format='json').status_code, 400)

    # ── Systems & labs ───────────────────────────────────────────────────
    def test_systems(self):
        self.check('GET', '/api/v1/layout/systems/', dict(admin=200, inc=200, asst=200, none=403))
        self.assertEqual(self.client_for(self.inc).get('/api/v1/layout/systems/').data['count'], 1)
        self.assertEqual(self.client_for(self.admin).get('/api/v1/layout/systems/').data['count'], 3)
        self.check('GET', f'/api/v1/layout/systems/{self.sys_b1.id}/', dict(admin=200, inc=404, asst=404, none=403))
        self.check('GET', f'/api/v1/layout/systems/lookup/?code=NGSYS-{self.sys_b1.id}', dict(admin=200, inc=404, asst=404, none=403))
        self.check('GET', f'/api/v1/layout/systems/lookup/?code=NGSYS-{self.sys_a1.id}', dict(admin=200, inc=200, asst=200, none=403))
        self.check('PATCH', f'/api/v1/layout/systems/{self.sys_a1.id}/', dict(admin=200, inc=403, asst=200, none=403),
                   body={'status': 'non-functional'})
        self.assertEqual(self.client_for(self.asst).patch(f'/api/v1/layout/systems/{self.sys_b1.id}/', {'status': 'inactive'},
                                                          format='json').status_code, 404)

    def test_systems_list_is_not_capped_at_100(self):
        for i in range(150):
            item = LayoutItem.objects.create(name=f'BULK-{i:03d}', item_type='computer', parent=self.room_a2)
            System.objects.create(layout_item=item, lab=self.lab_a2, host_name=item.name)
        data = self.client_for(self.admin).get('/api/v1/layout/systems/').data
        self.assertEqual(data['count'], 153)
        self.assertEqual(len(data['results']), 153)

    def test_labs(self):
        self.check('GET', '/api/v1/layout/labs/', dict(admin=200, inc=200, asst=200, none=403))
        self.check('GET', f'/api/v1/layout/labs/{self.lab_b1.id}/', dict(admin=200, inc=404, asst=404, none=403))
        self.check('PATCH', f'/api/v1/layout/labs/{self.lab_a1.id}/', dict(admin=200, inc=403, asst=403, none=403),
                   body={'capacity': 30})
        scoped = self.client_for(self.asst).get('/api/v1/layout/labs/').data['results']
        self.assertEqual([lab['id'] for lab in scoped], [self.lab_a1.id])
        self.assertNotIn('@', str(scoped))   # no nested user records / e-mails
        self.assertNotIn('building_name', scoped[0])
        admin_labs = self.client_for(self.admin).get('/api/v1/layout/labs/').data['results']
        self.assertEqual(len(admin_labs), 3)
        self.assertNotIn('@', str(admin_labs))
        # instructor_ids / assistant_ids are no longer accepted on lab PATCH.
        self.client_for(self.admin).patch(f'/api/v1/layout/labs/{self.lab_a1.id}/', {'assistant_ids': [self.asst_b.id]}, format='json')
        self.assertFalse(self.lab_a1.assistants.filter(pk=self.asst_b.pk).exists())

    # ── Faults & requests ────────────────────────────────────────────────
    def test_fault_lists_are_scoped(self):
        def ids(user):
            return {f['fault_id'] for f in self.client_for(user).get('/api/v1/faults/?page_size=100').data['results']}
        self.assertEqual(ids(self.admin), {self.fault_a1.fault_id, self.fault_a1_by_inc.fault_id, self.fault_b1.fault_id, self.fault_a2.fault_id})
        self.assertEqual(ids(self.asst), {self.fault_a1.fault_id, self.fault_a1_by_inc.fault_id})
        self.assertEqual(ids(self.inc), {self.fault_a1_by_inc.fault_id})
        self.check('GET', '/api/v1/faults/', dict(admin=200, inc=200, asst=200, none=403))

    def test_fault_create_requires_a_system_in_my_labs(self):
        out = {'system_id': self.sys_b1.id, 'fault_type': 'Hardware', 'description': 'out of scope probe'}
        self.check('POST', '/api/v1/faults/', dict(admin=403, inc=400, asst=400, none=403), body=out)
        self.assertFalse(FaultReport.objects.filter(description='out of scope probe').exists())
        ins = {'system_id': self.sys_a1.id, 'fault_type': 'Hardware', 'description': 'in scope probe', 'risk_factor': 5}
        self.check('POST', '/api/v1/faults/', dict(admin=403, inc=201, asst=201, none=403), body=ins)
        # The incharge's risk value is ignored (the assistant who handles it sets risk).
        self.assertEqual(FaultReport.objects.get(description='in scope probe', reported_by=self.inc).risk_factor, 1)
        self.assertEqual(FaultReport.objects.get(description='in scope probe', reported_by=self.asst).risk_factor, 5)

    def test_fault_detail_out_of_scope(self):
        url = f'/api/v1/faults/{self.fault_b1.fault_id}/'
        self.check('GET', url, dict(admin=200, inc=404, asst=404, none=403))
        self.check('PATCH', url, dict(admin=403, inc=404, asst=404, none=403), body={'status': 'resolved'})
        self.check('DELETE', url, dict(admin=204, inc=404, asst=403, none=403))

    def test_fault_updates_by_role(self):
        # Incharge: only their own, only text fields.
        c = self.client_for(self.inc)
        self.assertEqual(c.patch(f'/api/v1/faults/{self.fault_a1.fault_id}/', {'description': 'x' * 12}, format='json').status_code, 404)
        self.assertEqual(c.patch(f'/api/v1/faults/{self.fault_a1_by_inc.fault_id}/', {'description': 'updated text'}, format='json').status_code, 200)
        # Assistant: status of faults in their lab; admin observes.
        self.assertEqual(self.client_for(self.asst).patch(f'/api/v1/faults/{self.fault_a1.fault_id}/', {'status': 'in-progress'},
                                                          format='json').status_code, 200)
        self.assertEqual(self.client_for(self.admin).patch(f'/api/v1/faults/{self.fault_a1.fault_id}/', {'status': 'resolved'},
                                                           format='json').status_code, 403)

    def test_resource_requests(self):
        out = {'system_id': self.sys_b1.id, 'resource_name': 'probe', 'description': 'out of scope'}
        self.check('POST', '/api/v1/resources/', dict(admin=403, inc=400, asst=400, none=403), body=out)
        self.assertFalse(ResourceRequest.objects.filter(description='out of scope').exists())
        url = f'/api/v1/resources/{self.req_b1.resource_id}/'
        self.check('GET', url, dict(admin=200, inc=404, asst=404, none=403))
        self.check('PATCH', url, dict(admin=200, inc=404, asst=404, none=403), body={'status': 'Denied'})
        self.check('DELETE', f'/api/v1/resources/{self.req_a1.resource_id}/', dict(admin=204, inc=404, asst=403, none=403))
        def ids(user):
            return {r['resource_id'] for r in self.client_for(user).get('/api/v1/resources/').data['results']}
        self.assertEqual(ids(self.asst), set())   # req_a1 was deleted by the admin above
        self.assertEqual(ids(self.admin), {self.req_b1.resource_id})

    # ── Monitoring ───────────────────────────────────────────────────────
    def test_monitoring(self):
        self.check('GET', '/api/v1/monitoring/', dict(admin=200, inc=403, asst=200, none=403))
        hosts = {m['hostname'] for m in self.client_for(self.asst).get('/api/v1/monitoring/').data['machines']}
        self.assertEqual(hosts, {'PC-A1'})
        self.check('GET', f'/api/v1/monitoring/?item_id={self.pc_b1.id}', dict(admin=200, inc=404, asst=404, none=403))
        self.check('GET', f'/api/v1/monitoring/?item_id={self.room_a1.id}', dict(admin=404, inc=404, asst=404, none=403))
        inc_view = self.client_for(self.inc).get(f'/api/v1/monitoring/?item_id={self.pc_a1.id}').data
        self.assertNotIn('top_processes', inc_view)
        self.assertNotIn('logged_in_users', inc_view)
        self.assertIn('top_processes', self.client_for(self.asst).get(f'/api/v1/monitoring/?item_id={self.pc_a1.id}').data)
        for path in ('history', 'uptime', 'analytics/yearly', 'analytics/monthly', 'analytics/daily'):
            self.check('GET', f'/api/v1/monitoring/{path}/?item_id={self.pc_a1.id}', dict(admin=200, inc=403, asst=200, none=403))
            self.check('GET', f'/api/v1/monitoring/{path}/?item_id={self.pc_b1.id}', dict(admin=200, inc=403, asst=404, none=403))
        self.check('GET', '/api/v1/monitoring/config/', dict(admin=200, inc=403, asst=403, none=403))

    def test_legacy_telemetry_and_agent_downloads(self):
        self.check('GET', '/api/system-status/', dict(admin=200, inc=403, asst=403, none=403))
        self.assertEqual(self.client_for(None).get('/api/system-status/').status_code, 401)
        self.check('GET', '/api/agent/script.py', dict(admin=200, inc=403, asst=200, none=403))

    # ── Reports & admin oversight ────────────────────────────────────────
    def test_reports(self):
        self.check('GET', '/api/v1/reports/', dict(admin=200, inc=403, asst=200, none=403))
        self.check('GET', f'/api/v1/reports/?lab_id={self.lab_b1.id}', dict(admin=200, inc=403, asst=404, none=403))
        self.check('GET', f'/api/v1/reports/details/?lab_id={self.lab_b1.id}', dict(admin=200, inc=403, asst=404, none=403))
        details = self.client_for(self.asst).get('/api/v1/reports/details/').data
        self.assertEqual({s['host_name'] for s in details['systems']}, {'PC-A1'})
        self.check('GET', '/api/v1/reports/maintenance-summary/', dict(admin=200, inc=403, asst=200, none=403))
        self.check('GET', f'/api/v1/reports/maintenance-summary/?lab_id={self.lab_b1.id}', dict(admin=200, inc=403, asst=404, none=403))
        for url in ('/api/v1/reports/replacement-costs/', '/api/v1/reports/pc-status/',
                    '/api/v1/admin/staff-activity/', '/api/v1/admin/budget-summary/'):
            self.check('GET', url, dict(admin=200, inc=403, asst=403, none=403))
        today = date.today().isoformat()
        own = f'/api/v1/admin/task-sheet/?user_id={self.asst.id}&start={today}&end={today}'
        self.check('GET', own, dict(admin=200, inc=403, asst=200, none=403))
        other = f'/api/v1/admin/task-sheet/?user_id={self.asst_b.id}&start={today}&end={today}'
        self.check('GET', other, dict(admin=200, inc=403, asst=403, none=403))

    # ── People & assignments ─────────────────────────────────────────────
    def test_people_admin_only(self):
        for url in ('/api/v1/users/', '/api/v1/privileges/stats/', '/api/v1/privileges/config/'):
            self.check('GET', url, dict(admin=200, inc=403, asst=403, none=403))
        self.check('GET', '/api/v1/privileges/assignments/', dict(admin=200, inc=200, asst=200, none=403))
        own = self.client_for(self.inc).get('/api/v1/privileges/assignments/').data['results']
        self.assertEqual([a['lab'] for a in own], [self.lab_a1.id])
        self.check('PATCH', f'/api/v1/users/{self.noroles.id}/', dict(admin=200, inc=403, asst=403, none=403),
                   body={'role': 'No Roles'})

    def test_admin_onboards_without_signup(self):
        c = self.client_for(self.admin)
        resp = c.post('/api/v1/users/create/', {
            'username': 'newasst', 'email': 'newasst@example.test', 'password': 'StartPass123', 'role': 'Lab Assistant',
            'assignments': [{'lab': self.lab_a2.id, 'role_type': 'assistant'}],
        }, format='json')
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(resp.data['user']['assigned_labs'], ['LabA2'])
        # One bad assignment rolls back the whole account.
        resp = c.post('/api/v1/users/create/', {
            'username': 'second', 'email': 'second@example.test', 'password': 'StartPass123', 'role': 'Lab Assistant',
            'assignments': [{'lab': self.lab_a2.id, 'role_type': 'assistant'}],   # LabA2 already has an assistant (limit 1)
        }, format='json')
        self.assertEqual(resp.status_code, 400)
        self.assertFalse(User.objects.filter(username='second').exists())
        resp = c.post('/api/v1/users/create/', {'username': 'stu', 'email': 'stu@example.test', 'password': 'StartPass123',
                                                'role': 'Students'}, format='json')
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(c.patch(f'/api/v1/users/{self.admin.id}/', {'role': 'No Roles'}, format='json').status_code, 400)

    def test_signup_endpoints_are_gone(self):
        anon = self.client_for(None)
        for url in ('/api/v1/auth/register/', '/api/v1/auth/signup-otp/', '/api/v1/auth/signup-verify/'):
            with self.subTest(url=url):
                resp = anon.post(url, {'username': 'sneaky', 'email': 'sneaky@example.test',
                                       'password': 'ProbePass123!', 'confirm_password': 'ProbePass123!', 'otp': '123456'}, format='json')
                self.assertEqual(resp.status_code, 404)
        self.assertFalse(User.objects.filter(username='sneaky').exists())

    def test_role_change_revokes_scope_immediately(self):
        self.client_for(self.admin).patch(f'/api/v1/users/{self.asst.id}/', {'role': 'No Roles'}, format='json')
        self.asst.refresh_from_db()
        self.assertFalse(LabAssignment.objects.filter(user=self.asst).exists())
        self.assertEqual(self.client_for(self.asst).get('/api/v1/faults/').status_code, 403)

    def test_expired_assignment_is_out_of_scope(self):
        LabAssignment.objects.filter(user=self.asst).update(end_date=date(2000, 1, 1))
        c = self.client_for(self.asst)
        self.assertEqual(c.get(f'/api/v1/layout/view/?parent_id={self.room_a1.id}').status_code, 404)
        self.assertEqual(c.get('/api/v1/layout/view/').data['children'], [])
        self.assertEqual(c.get('/api/v1/faults/').data['count'], 0)


class HomePayloadTests(ScopedFixture):
    def test_admin_home_lists_decisions(self):
        data = self.client_for(self.admin).get('/api/v1/home/').data
        flagged = {row['name']: row['attention'] for row in data['labs_needing_attention']}
        self.assertIn('no_assistant', flagged['LabA2'])
        self.assertEqual(data['unassigned_work']['faults'], 1)   # fault_a2 in a lab nobody staffs
        self.assertEqual(data['waiting_accounts']['count'], 1)
        self.assertIn('spending', data)

    def test_assistant_home_is_my_work_queue(self):
        data = self.client_for(self.asst).get('/api/v1/home/').data
        self.assertEqual({f['id'] for f in data['faults']['items']}, {self.fault_a1.fault_id, self.fault_a1_by_inc.fault_id})
        self.assertEqual([lab['name'] for lab in data['labs']], ['LabA1'])
        self.assertEqual(data['requests']['count'], 1)

    def test_incharge_home_is_lab_health_and_my_reports(self):
        data = self.client_for(self.inc).get('/api/v1/home/').data
        self.assertEqual([lab['name'] for lab in data['labs']], ['LabA1'])
        self.assertEqual({f['id'] for f in data['my_faults']}, {self.fault_a1_by_inc.fault_id})
        self.assertEqual({r['id'] for r in data['my_requests']}, {self.req_a1.resource_id})


class DenyByDefaultTests(ScopedFixture):
    PUBLIC = {'LoginView', 'ForgotPasswordRequestView', 'ForgotPasswordVerifyView', 'ContactView'}

    def test_every_api_view_declares_roles_or_is_an_allowed_public_view(self):
        for pattern in api_urls.urlpatterns:
            self.assertIsInstance(pattern, URLPattern)
            view_class = getattr(pattern.callback, 'view_class', None)
            if view_class is None:      # get_csrf_token (plain function, no data)
                self.assertEqual(pattern.callback.__name__, 'get_csrf_token')
                continue
            with self.subTest(view=view_class.__name__):
                if view_class.__name__ in self.PUBLIC:
                    self.assertEqual(view_class.permission_classes, [AllowAny])
                    continue
                self.assertTrue(issubclass(view_class, ScopedAPIView))
                self.assertTrue(view_class.roles or view_class.role_policy)

    def test_a_view_without_a_policy_is_closed(self):
        from rest_framework.test import APIRequestFactory

        class Undeclared(ScopedAPIView):
            def get(self, request):
                from rest_framework.response import Response
                return Response({'ok': True})

        request = APIRequestFactory().get('/x/')
        from rest_framework.test import force_authenticate
        force_authenticate(request, user=self.admin)
        self.assertEqual(Undeclared.as_view()(request).status_code, 403)

    def test_resolver_has_no_unexpected_monitoring_routes(self):
        names = {p.name for p in get_resolver().url_patterns if hasattr(p, 'name')}
        self.assertNotIn('api-register', names)
