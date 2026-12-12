"""Shared fixture: two buildings, three labs, one account per role.

    Block A / A Floor 1 / LabA1   inc_a (Incharge), asst_a (Assistant)
    Block A / A Floor 1 / LabA2   nobody assigned
    Block B / B Floor 1 / LabB1   inc_b (Incharge), asst_b (Assistant)

"In scope" for inc_a / asst_a means LabA1; LabB1 ids are the out-of-scope probes.
"""
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from faults.models import FaultReport
from login_manager.models import User
from monitoring.models import SystemCurrent, SystemInfo
from resources.models import ResourceRequest
from system_layout.models import Lab, LabAssignment, LayoutItem, System

PASSWORD = 'ProbePass123!'

TEST_SETTINGS = dict(
    EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend',
    NEXUSGRID_AGENT_TOKEN='test-agent-token',
    # CI runs with DEBUG=false, which would enable SECURE_SSL_REDIRECT and
    # 301-redirect every http test request before it reaches a view.
    SECURE_SSL_REDIRECT=False,
    SESSION_COOKIE_SECURE=False,
    CSRF_COOKIE_SECURE=False,
)


@override_settings(**TEST_SETTINGS)
class ScopedFixture(TestCase):
    @classmethod
    def setUpTestData(cls):
        mk = lambda name, role: User.objects.create_user(name, f'{name}@example.test', PASSWORD, role=role)  # noqa: E731
        cls.admin = mk('admin1', 'Administrator')
        cls.inc = mk('inc_a', 'Lab Incharge')
        cls.asst = mk('asst_a', 'Lab Assistant')
        cls.inc_b = mk('inc_b', 'Lab Incharge')
        cls.asst_b = mk('asst_b', 'Lab Assistant')
        cls.noroles = mk('waiting1', 'No Roles')

        cls.building_a = LayoutItem.objects.create(name='Block A', item_type='building')
        cls.building_b = LayoutItem.objects.create(name='Block B', item_type='building')
        cls.floor_a = LayoutItem.objects.create(name='A Floor 1', item_type='floor', parent=cls.building_a)
        cls.floor_b = LayoutItem.objects.create(name='B Floor 1', item_type='floor', parent=cls.building_b)
        cls.room_a1 = LayoutItem.objects.create(name='LabA1', item_type='room', parent=cls.floor_a)
        cls.room_a2 = LayoutItem.objects.create(name='LabA2', item_type='room', parent=cls.floor_a)
        cls.room_b1 = LayoutItem.objects.create(name='LabB1', item_type='room', parent=cls.floor_b)
        cls.lab_a1 = Lab.objects.create(layout_item=cls.room_a1, lab_name='LabA1', lab_code='A1', location='Block A > A Floor 1')
        cls.lab_a2 = Lab.objects.create(layout_item=cls.room_a2, lab_name='LabA2', lab_code='A2')
        cls.lab_b1 = Lab.objects.create(layout_item=cls.room_b1, lab_name='LabB1', lab_code='B1')
        for lab, user, rt in [(cls.lab_a1, cls.inc, 'incharge'), (cls.lab_a1, cls.asst, 'assistant'),
                              (cls.lab_b1, cls.inc_b, 'incharge'), (cls.lab_b1, cls.asst_b, 'assistant')]:
            LabAssignment.objects.create(lab=lab, user=user, role_type=rt, assigned_by=cls.admin)

        def pc(name, room, lab):
            item = LayoutItem.objects.create(name=name, item_type='computer', parent=room)
            return item, System.objects.create(layout_item=item, lab=lab, host_name=name, status='active')

        cls.pc_a1, cls.sys_a1 = pc('PC-A1', cls.room_a1, cls.lab_a1)
        cls.pc_a2, cls.sys_a2 = pc('PC-A2', cls.room_a2, cls.lab_a2)
        cls.pc_b1, cls.sys_b1 = pc('PC-B1', cls.room_b1, cls.lab_b1)

        def fault(system, by, status='unaddressed'):
            return FaultReport.objects.create(system_name=system, reported_by=by, fault_type='Hardware',
                                              description=f'broken {system.host_name}', status=status)

        cls.fault_a1 = fault(cls.sys_a1, cls.inc_b)          # in asst_a's lab, filed by someone else
        cls.fault_a1_by_inc = fault(cls.sys_a1, cls.inc)     # inc_a's own report
        cls.fault_b1 = fault(cls.sys_b1, cls.inc_b)          # out of scope for *_a
        cls.fault_a2 = fault(cls.sys_a2, cls.admin)          # unassigned lab
        cls.req_a1 = ResourceRequest.objects.create(system_name=cls.sys_a1, requested_by=cls.inc, resource_name='RAM', description='more RAM')
        cls.req_b1 = ResourceRequest.objects.create(system_name=cls.sys_b1, requested_by=cls.inc_b, resource_name='Mouse', description='broken')

        for host in ('PC-A1', 'PC-B1'):
            info = SystemInfo.objects.create(hostname=host, cpu_usage=12.0, memory_usage_percent=40.0,
                                             top_processes=[{'name': 'x.exe'}], logged_in_users='someone', users_count=1)
            SystemCurrent.objects.create(hostname=host, hostname_key=host.lower(), latest_info=info,
                                         last_seen_at=info.timestamp, health_state='online')

    def setUp(self):
        cache.clear()

    def client_for(self, user):
        c = APIClient()
        if user is not None:
            c.force_authenticate(user=user)
            c.force_login(user)   # plain Django views (monitoring/) read the session
        return c
